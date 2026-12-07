package app

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/win32"
)

// AppVersionString can be overridden at build time via:
// -ldflags "-X rockoon/internal/app.AppVersionString=..."
var AppVersionString = "3.0.0-a2"

type App struct {
	ctx           context.Context
	windowVisible atomic.Bool

	deepLinkMu       sync.Mutex
	startupDeepLinks []string

	brpCancelMu sync.Mutex
	brpCancels  map[string]*atomic.Bool

	gameCancelMu sync.Mutex
	gameCancels  map[string]*atomic.Bool

	hashCacheMu sync.Mutex
	hashCache   map[string]hashCacheEntry
}

type hashCacheEntry struct {
	size    int64
	modUnix int64
	sha256  string
}

func NewApp(startupArgs []string) *App {
	var links []string
	for _, arg := range startupArgs {
		if strings.HasPrefix(strings.ToLower(arg), "rockoon://") {
			links = append(links, arg)
		}
	}
	a := &App{
		startupDeepLinks: links,
		brpCancels:       make(map[string]*atomic.Bool),
		gameCancels:      make(map[string]*atomic.Bool),
		hashCache:        make(map[string]hashCacheEntry),
	}
	a.windowVisible.Store(true)
	return a
}

func (a *App) Startup(ctx context.Context) {
	a.ctx = ctx

	// Register rockoon:// URL scheme pointing to the current exe
	_ = win32.RegisterDeepLinkScheme("rockoon")
	// Clean up <exe>.old from previous portable update
	go a.CleanupOldExe()

	// Forward file drops to the frontend
	wailsRuntime.OnFileDrop(ctx, func(_ int, _ int, paths []string) {
		if len(paths) > 0 {
			wailsRuntime.EventsEmit(ctx, "file-drop", paths)
		}
	})
}

func (a *App) OnSecondInstanceLaunch(args []string) {
	if a.ctx == nil {
		return
	}
	a.raiseMainWindow()
	var urls []string
	for _, arg := range args {
		if strings.HasPrefix(strings.ToLower(arg), "rockoon://") {
			urls = append(urls, arg)
		}
	}
	if len(urls) > 0 {
		wailsRuntime.EventsEmit(a.ctx, "deep-link:open-url", urls)
	}
}

// OnUrlOpen handles macOS URL scheme launches (rockoon://...).
func (a *App) OnUrlOpen(rawURL string) {
	if !strings.HasPrefix(strings.ToLower(rawURL), "rockoon://") {
		return
	}
	if a.ctx == nil {
		a.deepLinkMu.Lock()
		a.startupDeepLinks = append(a.startupDeepLinks, rawURL)
		a.deepLinkMu.Unlock()
		return
	}
	a.raiseMainWindow()
	wailsRuntime.EventsEmit(a.ctx, "deep-link:open-url", []string{rawURL})
}

// AssetHandler serves local files for convertFileSrc() at /__local_file?path=...
func (a *App) AssetHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/__local_file" {
			filePath := r.URL.Query().Get("path")
			if idx := strings.IndexByte(filePath, '?'); idx != -1 {
				filePath = filePath[:idx]
			}
			if filePath == "" {
				http.Error(w, "missing path", http.StatusBadRequest)
				return
			}
			clean := filepath.Clean(filePath)
			info, err := os.Stat(clean)
			if err != nil || info.IsDir() {
				http.NotFound(w, r)
				return
			}
			if strings.EqualFold(filepath.Ext(clean), ".bmp") {
				w.Header().Set("Content-Type", "image/bmp")
			}
			http.ServeFile(w, r, clean)
			return
		}
		http.NotFound(w, r)
	})
}
