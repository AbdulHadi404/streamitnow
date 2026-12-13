package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/anacrolix/torrent"
)

// Only answer requests addressed to this device, so a web page can't reach the engine through
// DNS rebinding.
var loopbackHost = regexp.MustCompile(`^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$`)

func (e *Engine) routes() http.Handler {
	mux := http.NewServeMux()
	web, _ := fs.Sub(webFS, "web")
	static := http.FileServer(http.FS(web))
	mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		static.ServeHTTP(w, r)
	}))

	mux.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })

	// ---------- tabs (the phone app's tab bar) ----------
	mux.HandleFunc("GET /api/tabs", handle(func(w http.ResponseWriter, r *http.Request) error {
		var out []map[string]any
		for _, t := range e.orderedTabs() {
			t.mu.Lock()
			name := t.name
			if t.t != nil && t.t.Info() != nil {
				name = t.t.Name()
			}
			out = append(out, map[string]any{"id": t.ID, "pinned": t.Pinned, "hash": nullable(t.hash), "name": name, "page": t.Page})
			t.mu.Unlock()
		}
		return writeJSON(w, 200, map[string]any{"tabs": orEmpty(out)})
	}))
	mux.HandleFunc("POST /api/tabs", handle(func(w http.ResponseWriter, r *http.Request) error {
		return writeJSON(w, 201, map[string]string{"id": e.newTab().ID})
	}))
	mux.HandleFunc("DELETE /api/tabs/{id}", handle(func(w http.ResponseWriter, r *http.Request) error {
		e.closeTab(r.PathValue("id"))
		return writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/tabs/{id}/pin", handle(func(w http.ResponseWriter, r *http.Request) error {
		t := e.tab(r.PathValue("id"))
		if t == nil {
			return httpError{404, "No such tab"}
		}
		var body struct {
			Pinned bool            `json:"pinned"`
			Page   json.RawMessage `json:"page"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&body); err != nil {
			return httpError{400, "Bad request"}
		}
		if err := e.setPinned(t, body.Pinned, body.Page); err != nil {
			return err
		}
		return writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/tabs/{id}/page", handle(func(w http.ResponseWriter, r *http.Request) error {
		t := e.tab(r.PathValue("id"))
		if t == nil {
			return httpError{404, "No such tab"}
		}
		var body struct {
			Page json.RawMessage `json:"page"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&body); err != nil {
			return httpError{400, "Bad request"}
		}
		if err := e.setPage(t, body.Page); err != nil {
			return err
		}
		return writeJSON(w, 200, map[string]bool{"ok": true})
	}))

	// ---------- torrents (same API as server/index.js, scoped to the X-Tab header) ----------
	mux.HandleFunc("GET /api/torrents", handle(func(w http.ResponseWriter, r *http.Request) error {
		var list []map[string]any
		down, up := 0.0, 0.0
		for _, t := range e.orderedTabs() {
			t.mu.Lock()
			down += t.down
			up += t.up
			t.mu.Unlock()
		}
		if t := e.tab(r.Header.Get("X-Tab")); t != nil && t.torrent() != nil {
			list = append(list, t.summary())
		}
		return writeJSON(w, 200, map[string]any{
			"torrents": orEmpty(list),
			"stats":    map[string]any{"downloadSpeed": rate(down), "uploadSpeed": rate(up), "torrents": len(list)},
			"ffmpeg":   nil, // the app plays files with its own player
			"test":     testMode.Load(),
		})
	}))
	mux.HandleFunc("POST /api/torrents", handle(func(w http.ResponseWriter, r *http.Request) error {
		t := e.tab(r.Header.Get("X-Tab"))
		if t == nil {
			return httpError{404, "This tab was closed"}
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 20<<20))
		if err != nil {
			return httpError{400, "Could not read the request"}
		}
		var spec *torrent.TorrentSpec
		if strings.Contains(r.Header.Get("Content-Type"), "json") {
			var in struct {
				Magnet string `json:"magnet"`
			}
			json.Unmarshal(body, &in)
			spec, err = specFromText(in.Magnet)
		} else {
			spec, err = specFromBytes(body)
		}
		if err != nil {
			return err
		}
		hash, err := e.addTorrent(t, spec)
		if err != nil {
			return err
		}
		return writeJSON(w, 201, map[string]string{"infoHash": hash})
	}))
	mux.HandleFunc("GET /api/torrents/{hash}", handle(func(w http.ResponseWriter, r *http.Request) error {
		t, err := e.tabWith(r.PathValue("hash"))
		if err != nil {
			return err
		}
		if r.URL.Query().Get("summary") != "" {
			return writeJSON(w, 200, t.summary())
		}
		return writeJSON(w, 200, t.detail())
	}))
	mux.HandleFunc("DELETE /api/torrents/{hash}", handle(func(w http.ResponseWriter, r *http.Request) error {
		t, err := e.tabWith(r.PathValue("hash"))
		if err != nil {
			return err
		}
		t.dropTorrent(true)
		return writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/torrents/{hash}/files/{index}/keep", handle(func(w http.ResponseWriter, r *http.Request) error {
		t, f, err := e.file(r)
		if err != nil {
			return err
		}
		var body struct {
			Keep bool `json:"keep"`
		}
		json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body)
		i, _ := strconv.Atoi(r.PathValue("index"))
		t.mu.Lock()
		t.keep[i] = body.Keep
		t.mu.Unlock()
		if body.Keep {
			f.Download()
		} else {
			f.SetPriority(torrent.PiecePriorityNone)
		}
		return writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("GET /api/torrents/{hash}/files/{index}/ranges", handle(func(w http.ResponseWriter, r *http.Request) error {
		t, f, err := e.file(r)
		if err != nil {
			return err
		}
		return writeJSON(w, 200, map[string]any{"ranges": downloadedRanges(t.torrent(), f), "progress": fileProgress(f)})
	}))

	// ---------- streaming ----------
	stream := handle(func(w http.ResponseWriter, r *http.Request) error {
		_, f, err := e.file(r)
		if err != nil {
			return err
		}
		reader := f.NewReader()
		defer reader.Close()
		reader.SetContext(r.Context())
		reader.SetResponsive()
		reader.SetReadahead(16 << 20)
		name := path.Base(f.DisplayPath())
		w.Header().Set("Cache-Control", "no-store")
		if ct := mime.TypeByExtension(strings.ToLower(path.Ext(name))); ct != "" {
			w.Header().Set("Content-Type", ct)
		} else {
			w.Header().Set("Content-Type", "application/octet-stream")
		}
		http.ServeContent(w, r, name, time.Time{}, reader)
		return nil
	})
	mux.Handle("GET /stream/{hash}/{index}", stream)
	mux.Handle("GET /stream/{hash}/{index}/{name}", stream)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost.MatchString(r.Host) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// The tab that holds this torrent.
func (e *Engine) tabWith(hash string) (*Tab, error) {
	t := e.tabForHash(hash)
	if t == nil || t.torrent() == nil {
		return nil, httpError{404, "This torrent was closed"}
	}
	return t, nil
}

// The file named by {hash}/{index}, waiting for the torrent's metadata if needed.
func (e *Engine) file(r *http.Request) (*Tab, *torrent.File, error) {
	t, err := e.tabWith(r.PathValue("hash"))
	if err != nil {
		return nil, nil, err
	}
	tt := t.torrent()
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	select {
	case <-tt.GotInfo():
	case <-ctx.Done():
		return nil, nil, httpError{504, "Still looking for peers to fetch the torrent metadata"}
	}
	i, err := strconv.Atoi(r.PathValue("index"))
	files := tt.Files()
	if err != nil || i < 0 || i >= len(files) {
		return nil, nil, httpError{404, "File not found in torrent"}
	}
	return t, files[i], nil
}

// ---------- JSON shapes (match server/torrents.js) ----------

// rate reports a speed in whole bytes per second, like WebTorrent does.
func rate(v float64) int64 {
	if v < 1 {
		return 0
	}
	return int64(math.Round(v))
}

func (t *Tab) summary() map[string]any {
	t.mu.Lock()
	tt, name, addedAt, down, up := t.t, t.name, t.addedAt, t.down, t.up
	hash := t.hash
	t.mu.Unlock()
	s := map[string]any{"infoHash": hash, "name": name, "ready": false, "length": 0, "downloaded": 0, "progress": 0,
		"downloadSpeed": rate(down), "uploadSpeed": rate(up), "numPeers": 0, "fileCount": 0, "addedAt": addedAt, "done": false}
	if tt == nil {
		return s
	}
	if name == "" {
		s["name"] = hash
	}
	s["numPeers"] = tt.Stats().ActivePeers
	if tt.Info() != nil {
		length, done := tt.Length(), tt.BytesCompleted()
		s["name"] = tt.Name()
		s["ready"] = true
		s["length"] = length
		s["downloaded"] = done
		if length > 0 {
			s["progress"] = float64(done) / float64(length)
		}
		s["fileCount"] = len(tt.Files())
		s["done"] = length > 0 && done >= length
	}
	return s
}

func (t *Tab) detail() map[string]any {
	d := t.summary()
	t.mu.Lock()
	tt, magnet, stored := t.t, t.magnet, t.stored
	if t.Pinned {
		stored = "pinned" // the same folder is kept from now on
	}
	keep := map[int]bool{}
	for k, v := range t.keep {
		keep[k] = v
	}
	t.mu.Unlock()
	d["magnetURI"] = magnet
	d["storage"] = stored
	d["ramLimit"] = 0
	files := []map[string]any{}
	if tt != nil && tt.Info() != nil {
		multi := len(tt.Info().Files) > 0
		for i, f := range tt.Files() {
			p := f.DisplayPath()
			if multi {
				p = tt.Name() + "/" + p
			}
			files = append(files, map[string]any{
				"index": i, "name": path.Base(f.DisplayPath()), "path": p, "length": f.Length(),
				"downloaded": f.BytesCompleted(), "progress": fileProgress(f), "kind": fileKind(f.DisplayPath()), "keep": keep[i],
			})
		}
	}
	d["files"] = files
	return d
}

func fileProgress(f *torrent.File) float64 {
	if f.Length() == 0 {
		return 1
	}
	return float64(f.BytesCompleted()) / float64(f.Length())
}

// Downloaded parts of a file, as [startFraction, endFraction] pairs.
func downloadedRanges(tt *torrent.Torrent, f *torrent.File) [][2]float64 {
	out := [][2]float64{}
	if tt == nil || f.Length() == 0 {
		return out
	}
	pl := tt.Info().PieceLength
	frac := func(b int64) float64 {
		v := float64(b-f.Offset()) / float64(f.Length())
		return min(max(v, 0), 1)
	}
	first, end := f.BeginPieceIndex(), f.EndPieceIndex()
	run := -1
	for p := first; p <= end; p++ {
		have := p < end && tt.PieceState(p).Complete
		if have && run < 0 {
			run = p
		}
		if !have && run >= 0 {
			out = append(out, [2]float64{frac(int64(run) * pl), frac(int64(p) * pl)})
			run = -1
		}
	}
	return out
}

// ---------- helpers ----------

func handle(fn func(http.ResponseWriter, *http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		err := fn(w, r)
		if err == nil {
			return
		}
		status := 500
		var he httpError
		if errors.As(err, &he) {
			status = he.status
		}
		writeJSON(w, status, map[string]string{"error": err.Error()})
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) error {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(v)
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func orEmpty(v []map[string]any) []map[string]any {
	if v == nil {
		return []map[string]any{}
	}
	return v
}

func fetchTorrent(u string) ([]byte, error) {
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Get(u)
	if err != nil {
		return nil, httpError{400, fmt.Sprintf("Could not fetch .torrent: %v", err)}
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, httpError{400, fmt.Sprintf("Could not fetch .torrent (HTTP %d)", resp.StatusCode)}
	}
	return io.ReadAll(io.LimitReader(resp.Body, 20<<20))
}
