// Package engine is the torrent engine of the StreamItNow phone app. The app calls Start, then shows
// the engine's pages (public/, embedded at build time) in a web view. It serves the same HTTP API as
// server/ does for the desktop app, with one torrent per tab, and adds /api/tabs for the tab bar.
//
// Tab data lives in <dataDir>/tabs/<id>. Closing a tab deletes its folder. A pinned tab also has a
// tab.json there and is reopened by the next Start; every other folder is deleted at Start and Stop.
package engine

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/storage"
)

//go:embed all:web
var webFS embed.FS

var (
	startMu sync.Mutex
	running *Engine
	// Development builds turn this on to show the sample videos on the home screen.
	testMode atomic.Bool
)

// SetTest shows the sample videos (development builds only). Call it before Start.
func SetTest(on bool) { testMode.Store(on) }

// Start runs the engine on 127.0.0.1 and returns its port. dataDir must be a folder private to the
// app. Calling Start again while it runs returns the same port.
func Start(dataDir string) (int, error) {
	startMu.Lock()
	defer startMu.Unlock()
	if running != nil {
		return running.port, nil
	}
	e, err := newEngine(dataDir)
	if err != nil {
		return 0, err
	}
	running = e
	return e.port, nil
}

// Stop closes every torrent and deletes the folders of all tabs that aren't pinned.
func Stop() {
	startMu.Lock()
	defer startMu.Unlock()
	if running == nil {
		return
	}
	running.close()
	running = nil
}

// Port is the port of the running engine, or 0.
func Port() int {
	startMu.Lock()
	defer startMu.Unlock()
	if running == nil {
		return 0
	}
	return running.port
}

type Engine struct {
	dir      string // <dataDir>/tabs
	client   *torrent.Client
	fallback storage.ClientImplCloser
	ln       net.Listener
	srv      *http.Server
	port     int
	ctx      context.Context
	cancel   context.CancelFunc

	mu    sync.Mutex
	tabs  map[string]*Tab
	order []string
}

func newEngine(dataDir string) (*Engine, error) {
	dir := filepath.Join(dataDir, "tabs")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	e := &Engine{dir: dir, tabs: map[string]*Tab{}}
	e.ctx, e.cancel = context.WithCancel(context.Background())

	// Pinned tabs come back; anything else is left over from a run that didn't stop cleanly.
	pinned := e.readPinned()

	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	cfg := torrent.NewDefaultClientConfig()
	cfg.ListenPort = 0
	cfg.NoDefaultPortForwarding = true // don't open ports on the router
	cfg.Seed = false
	cfg.Slogger = quiet
	// Every torrent gets storage in its tab's folder; this is only here so the client doesn't
	// create a default one with a database file.
	e.fallback = storage.NewFileOpts(storage.NewFileClientOpts{
		ClientBaseDir:   filepath.Join(dir, ".unused"),
		PieceCompletion: storage.NewMapPieceCompletion(),
		DisableMmap:     true,
	})
	cfg.DefaultStorage = e.fallback
	client, err := torrent.NewClient(cfg)
	if err != nil {
		return nil, fmt.Errorf("starting torrent client: %w", err)
	}
	e.client = client

	for _, rec := range pinned {
		e.restore(rec)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		client.Close()
		return nil, err
	}
	e.ln = ln
	e.port = ln.Addr().(*net.TCPAddr).Port
	e.srv = &http.Server{Handler: e.routes(), ReadHeaderTimeout: 15 * time.Second}
	go e.serve()
	go e.sampleSpeeds()
	return e, nil
}

// serve keeps the HTTP server up. iOS can close a suspended app's sockets, so a broken listener is
// opened again on the same port.
func (e *Engine) serve() {
	for {
		err := e.srv.Serve(e.ln)
		if e.ctx.Err() != nil || errors.Is(err, http.ErrServerClosed) {
			return
		}
		for e.ctx.Err() == nil {
			time.Sleep(300 * time.Millisecond)
			ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", e.port))
			if err == nil {
				e.ln = ln
				break
			}
		}
	}
}

func (e *Engine) close() {
	e.cancel()
	e.srv.Close()
	e.mu.Lock()
	tabs := make([]*Tab, 0, len(e.tabs))
	for _, t := range e.tabs {
		tabs = append(tabs, t)
	}
	e.tabs = map[string]*Tab{}
	e.order = nil
	e.mu.Unlock()
	for _, t := range tabs {
		t.dropTorrent(false)
	}
	e.client.Close()
	e.fallback.Close()
	for _, t := range tabs {
		if !t.Pinned {
			os.RemoveAll(t.dir)
		}
	}
	os.RemoveAll(filepath.Join(e.dir, ".unused"))
}
