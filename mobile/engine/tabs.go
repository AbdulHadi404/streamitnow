package engine

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/anacrolix/torrent/storage"
)

// Extra public trackers help magnet links that ship with few (or no) trackers.
var trackers = []string{
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://open.stealth.si:80/announce",
	"udp://tracker.torrent.eu.org:451/announce",
	"udp://exodus.desync.com:6969/announce",
	"udp://open.demonii.com:1337/announce",
	"udp://explodie.org:6969/announce",
	"udp://tracker.dler.org:6969/announce",
	"udp://tracker.qu.ax:6969/announce",
}

type Tab struct {
	ID     string
	Pinned bool
	// What the tab page needs to come back the same way ({route, storage}); kept only when pinned.
	Page json.RawMessage

	dir string

	mu      sync.Mutex
	t       *torrent.Torrent
	st      storage.ClientImplCloser
	hash    string
	name    string
	magnet  string
	addedAt int64
	keep    map[int]bool
	stored  string // "disk" for a new torrent, "pinned" when reopened from a pinned tab's folder

	down, up              float64 // bytes/s
	lastRead, lastWritten int64
	lastSample            time.Time
}

// What's written to tab.json while a tab is pinned.
type pinRecord struct {
	ID    string          `json:"id"`
	Order int             `json:"order"`
	Page  json.RawMessage `json:"page,omitempty"`
}

var validID = regexp.MustCompile(`^[a-f0-9]{12}$`)

func newID() string {
	b := make([]byte, 6)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// ---------- tab list ----------

func (e *Engine) newTab() *Tab {
	t := &Tab{ID: newID(), keep: map[int]bool{}}
	t.dir = filepath.Join(e.dir, t.ID)
	e.mu.Lock()
	e.tabs[t.ID] = t
	e.order = append(e.order, t.ID)
	e.mu.Unlock()
	return t
}

func (e *Engine) tab(id string) *Tab {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.tabs[id]
}

// Tabs in display order: pinned ones first.
func (e *Engine) orderedTabs() []*Tab {
	e.mu.Lock()
	defer e.mu.Unlock()
	var pinned, rest []*Tab
	for _, id := range e.order {
		if t := e.tabs[id]; t != nil && t.Pinned {
			pinned = append(pinned, t)
		} else if t != nil {
			rest = append(rest, t)
		}
	}
	return append(pinned, rest...)
}

func (e *Engine) tabForHash(hash string) *Tab {
	hash = strings.ToLower(hash)
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, t := range e.tabs {
		t.mu.Lock()
		h := t.hash
		t.mu.Unlock()
		if h == hash {
			return t
		}
	}
	return nil
}

func (e *Engine) closeTab(id string) {
	e.mu.Lock()
	t := e.tabs[id]
	delete(e.tabs, id)
	for i, x := range e.order {
		if x == id {
			e.order = append(e.order[:i], e.order[i+1:]...)
			break
		}
	}
	e.mu.Unlock()
	if t != nil {
		t.dropTorrent(true)
		os.RemoveAll(t.dir)
	}
}

// ---------- torrents ----------

// Add the torrent to the tab, closing (and deleting) the one it had.
func (e *Engine) addTorrent(t *Tab, spec *torrent.TorrentSpec) (string, error) {
	hash := spec.InfoHash.HexString()
	if other := e.tabForHash(hash); other != nil {
		if other == t {
			return hash, nil
		}
		return "", httpError{409, "This torrent is already open in another tab"}
	}
	t.dropTorrent(true)
	return hash, t.open(e, spec, "disk")
}

func (t *Tab) open(e *Engine, spec *torrent.TorrentSpec, stored string) error {
	for _, tr := range trackers {
		spec.Trackers = append(spec.Trackers, []string{tr})
	}
	st := storage.NewFileOpts(storage.NewFileClientOpts{
		ClientBaseDir:   filepath.Join(t.dir, "data"),
		PieceCompletion: storage.NewMapPieceCompletion(),
		DisableMmap:     true,
	})
	spec.Storage = st
	tt, _, err := e.client.AddTorrentSpec(spec)
	if err != nil {
		st.Close()
		return httpError{400, err.Error()}
	}
	t.mu.Lock()
	t.t = tt
	t.st = st
	t.hash = spec.InfoHash.HexString()
	t.name = spec.DisplayName
	t.magnet = magnetFor(spec)
	t.addedAt = time.Now().UnixMilli()
	t.keep = map[int]bool{}
	t.stored = stored
	t.down, t.up, t.lastRead, t.lastWritten = 0, 0, 0, 0
	t.mu.Unlock()
	go func() {
		select {
		case <-tt.GotInfo():
			t.mu.Lock()
			same := t.t == tt
			pinned := t.Pinned
			t.mu.Unlock()
			if same && pinned {
				t.saveMeta()
			}
		case <-tt.Closed():
		}
	}()
	if t.Pinned {
		t.saveMeta()
	}
	return nil
}

// Close the tab's torrent. With wipe, also delete what it downloaded.
func (t *Tab) dropTorrent(wipe bool) {
	t.mu.Lock()
	tt, st := t.t, t.st
	t.t, t.st, t.hash, t.name, t.magnet = nil, nil, "", "", ""
	t.mu.Unlock()
	if tt != nil {
		tt.Drop()
	}
	if st != nil {
		st.Close()
	}
	if wipe {
		os.RemoveAll(filepath.Join(t.dir, "data"))
		os.Remove(filepath.Join(t.dir, "meta.torrent"))
		os.Remove(filepath.Join(t.dir, "magnet.txt"))
	}
}

func (t *Tab) torrent() *torrent.Torrent {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.t
}

func magnetFor(spec *torrent.TorrentSpec) string {
	q := url.Values{}
	q.Set("xt", "urn:btih:"+spec.InfoHash.HexString())
	if spec.DisplayName != "" {
		q.Set("dn", spec.DisplayName)
	}
	n := 0
	for _, tier := range spec.Trackers {
		for _, tr := range tier {
			if n < 10 {
				q.Add("tr", tr)
				n++
			}
		}
	}
	return "magnet:?" + strings.ReplaceAll(q.Encode(), "xt=urn%3Abtih%3A", "xt=urn:btih:")
}

// ---------- reading what the user pasted ----------

var (
	hexHash    = regexp.MustCompile(`^[a-fA-F0-9]{40}$`)
	base32Hash = regexp.MustCompile(`^[a-zA-Z2-7]{32}$`)
)

func specFromBytes(b []byte) (*torrent.TorrentSpec, error) {
	mi, err := metainfo.Load(bytes.NewReader(b))
	if err != nil {
		return nil, httpError{400, "That is not a valid .torrent file"}
	}
	spec, err := torrent.TorrentSpecFromMetaInfoErr(mi)
	if err != nil {
		return nil, httpError{400, "That is not a valid .torrent file"}
	}
	return spec, nil
}

func specFromText(s string) (*torrent.TorrentSpec, error) {
	s = strings.TrimSpace(s)
	switch {
	case s == "":
		return nil, httpError{400, "Paste a magnet link, info hash or .torrent URL"}
	case hexHash.MatchString(s) || base32Hash.MatchString(s):
		s = "magnet:?xt=urn:btih:" + s
	case strings.HasPrefix(strings.ToLower(s), "http://") || strings.HasPrefix(strings.ToLower(s), "https://"):
		b, err := fetchTorrent(s)
		if err != nil {
			return nil, err
		}
		return specFromBytes(b)
	}
	spec, err := torrent.TorrentSpecFromMagnetUri(s)
	if err != nil {
		return nil, httpError{400, "That is not a valid magnet link, info hash or .torrent file"}
	}
	return spec, nil
}

// ---------- pinned tabs ----------

func (t *Tab) record(order int) pinRecord {
	return pinRecord{ID: t.ID, Order: order, Page: t.Page}
}

func (e *Engine) setPinned(t *Tab, pinned bool, page json.RawMessage) error {
	t.mu.Lock()
	t.Pinned = pinned
	if pinned && len(page) > 0 {
		t.Page = page
	}
	if !pinned {
		t.Page = nil
	}
	t.mu.Unlock()
	if !pinned {
		// The kept pieces stay where they are until the tab closes or the app stops.
		os.Remove(filepath.Join(t.dir, "tab.json"))
		os.Remove(filepath.Join(t.dir, "meta.torrent"))
		os.Remove(filepath.Join(t.dir, "magnet.txt"))
		return nil
	}
	t.saveMeta()
	return e.writeRecords()
}

func (e *Engine) setPage(t *Tab, page json.RawMessage) error {
	t.mu.Lock()
	pinned := t.Pinned
	if pinned {
		t.Page = page
	}
	t.mu.Unlock()
	if !pinned {
		return nil
	}
	return e.writeRecords()
}

// Write tab.json for every pinned tab (also keeps their order).
func (e *Engine) writeRecords() error {
	var first error
	for i, t := range e.orderedTabs() {
		t.mu.Lock()
		pinned := t.Pinned
		rec := t.record(i)
		t.mu.Unlock()
		if !pinned {
			continue
		}
		b, _ := json.Marshal(rec)
		if err := os.MkdirAll(t.dir, 0o700); err != nil && first == nil {
			first = err
		}
		if err := os.WriteFile(filepath.Join(t.dir, "tab.json"), b, 0o600); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// Keep what's needed to reopen the torrent: the .torrent once known, the magnet link before that.
func (t *Tab) saveMeta() {
	tt := t.torrent()
	if tt == nil {
		return
	}
	os.MkdirAll(t.dir, 0o700)
	if tt.Info() != nil {
		mi := tt.Metainfo()
		var buf bytes.Buffer
		if err := mi.Write(&buf); err == nil {
			os.WriteFile(filepath.Join(t.dir, "meta.torrent"), buf.Bytes(), 0o600)
			os.Remove(filepath.Join(t.dir, "magnet.txt"))
			return
		}
	}
	t.mu.Lock()
	magnet := t.magnet
	t.mu.Unlock()
	os.WriteFile(filepath.Join(t.dir, "magnet.txt"), []byte(magnet), 0o600)
}

// Read the pinned tabs' records and delete every other tab folder.
func (e *Engine) readPinned() []pinRecord {
	entries, _ := os.ReadDir(e.dir)
	var recs []pinRecord
	for _, ent := range entries {
		dir := filepath.Join(e.dir, ent.Name())
		var rec pinRecord
		b, err := os.ReadFile(filepath.Join(dir, "tab.json"))
		if err == nil && json.Unmarshal(b, &rec) == nil && rec.ID == ent.Name() && validID.MatchString(rec.ID) {
			recs = append(recs, rec)
			continue
		}
		os.RemoveAll(dir)
	}
	for i := 1; i < len(recs); i++ {
		for j := i; j > 0 && recs[j].Order < recs[j-1].Order; j-- {
			recs[j], recs[j-1] = recs[j-1], recs[j]
		}
	}
	return recs
}

// Reopen a pinned tab and its torrent. The client checks the kept pieces and only fetches the rest.
func (e *Engine) restore(rec pinRecord) {
	t := &Tab{ID: rec.ID, Pinned: true, Page: rec.Page, keep: map[int]bool{}}
	t.dir = filepath.Join(e.dir, rec.ID)
	e.mu.Lock()
	e.tabs[t.ID] = t
	e.order = append(e.order, t.ID)
	e.mu.Unlock()

	var spec *torrent.TorrentSpec
	if b, err := os.ReadFile(filepath.Join(t.dir, "meta.torrent")); err == nil {
		spec, _ = specFromBytes(b)
	}
	if spec == nil {
		if b, err := os.ReadFile(filepath.Join(t.dir, "magnet.txt")); err == nil {
			spec, _ = specFromText(string(b))
		}
	}
	if spec == nil {
		os.RemoveAll(filepath.Join(t.dir, "data"))
		return
	}
	if err := t.open(e, spec, "pinned"); err != nil {
		fmt.Fprintln(os.Stderr, "restore:", err)
	}
}

// ---------- speeds ----------

func (e *Engine) sampleSpeeds() {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-e.ctx.Done():
			return
		case now := <-tick.C:
			for _, t := range e.orderedTabs() {
				tt := t.torrent()
				if tt == nil {
					continue
				}
				s := tt.Stats()
				read := s.BytesReadUsefulData.Int64()
				written := s.BytesWrittenData.Int64()
				t.mu.Lock()
				if !t.lastSample.IsZero() && t.t == tt {
					dt := now.Sub(t.lastSample).Seconds()
					if dt > 0 {
						t.down = 0.6*t.down + 0.4*float64(read-t.lastRead)/dt
						t.up = 0.6*t.up + 0.4*float64(written-t.lastWritten)/dt
					}
				}
				t.lastRead, t.lastWritten, t.lastSample = read, written, now
				t.mu.Unlock()
			}
		}
	}
}

// ---------- files ----------

var (
	videoExt   = set(".mp4", ".m4v", ".mkv", ".webm", ".avi", ".mov", ".wmv", ".flv", ".ts", ".m2ts", ".mts", ".mpg", ".mpeg", ".ogv", ".3gp", ".divx", ".vob")
	audioExt   = set(".mp3", ".m4a", ".aac", ".flac", ".ogg", ".oga", ".opus", ".wav", ".wma", ".alac", ".ape", ".mka", ".ac3", ".dts")
	subExt     = set(".srt", ".vtt", ".ass", ".ssa", ".sub", ".smi", ".sami")
	imageExt   = set(".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp")
	archiveExt = set(".zip", ".rar", ".7z", ".tar", ".gz")
)

func set(xs ...string) map[string]bool {
	m := map[string]bool{}
	for _, x := range xs {
		m[x] = true
	}
	return m
}

func fileKind(name string) string {
	ext := strings.ToLower(path.Ext(name))
	switch {
	case videoExt[ext]:
		return "video"
	case audioExt[ext]:
		return "audio"
	case subExt[ext]:
		return "subtitle"
	case imageExt[ext]:
		return "image"
	case archiveExt[ext]:
		return "archive"
	}
	return "other"
}

type httpError struct {
	status int
	msg    string
}

func (e httpError) Error() string { return e.msg }
