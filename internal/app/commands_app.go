package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/win32"
)

type Capabilities struct {
	SelfUpdate     bool `json:"selfUpdate"`
	PortableUpdate bool `json:"portableUpdate"`
}

type DialogFilter struct {
	Name       string   `json:"name"`
	Extensions []string `json:"extensions"`
}

type OpenDialogOptions struct {
	Title       string         `json:"title"`
	Directory   bool           `json:"directory"`
	Multiple    bool           `json:"multiple"`
	DefaultPath string         `json:"defaultPath"`
	Filters     []DialogFilter `json:"filters"`
}

type SaveDialogOptions struct {
	Title       string         `json:"title"`
	DefaultPath string         `json:"defaultPath"`
	Filters     []DialogFilter `json:"filters"`
}

func (a *App) Log(level string, msg string) {
	if len(msg) > 150 {
		msg = "Message is too long! " + msg[:150]
	}
	log.Printf("[%s] [UI] %s", strings.ToUpper(level), msg)
}

func (a *App) LogLevel() string {
	lvl := strings.ToLower(strings.TrimSpace(os.Getenv("ROCKOON_LOG")))
	if lvl == "" {
		lvl = strings.ToLower(strings.TrimSpace(os.Getenv("RUST_LOG")))
	}
	switch lvl {
	case "error", "warn", "info", "debug", "trace", "off":
		return lvl
	default:
		return "error"
	}
}

func (a *App) AppVersion() string {
	return AppVersionString
}

func (a *App) HideWindow() {
	if a.ctx == nil {
		return
	}
	a.windowVisible.Store(false)
	wailsRuntime.WindowHide(a.ctx)
}

func (a *App) ShowWindow() {
	a.raiseMainWindow()
}

func (a *App) raiseMainWindow() {
	if a.ctx == nil {
		return
	}
	a.windowVisible.Store(true)
	wailsRuntime.WindowUnminimise(a.ctx)
	wailsRuntime.WindowShow(a.ctx)
	hwnd := win32.FindOwnMainWindow(0)
	if hwnd != 0 {
		win32.RaiseWindowByPID(uint32(os.Getpid()))
		go func() {
			time.Sleep(120 * time.Millisecond)
			win32.FlashWindowAttention(hwnd)
		}()
	}
}

func (a *App) ToggleWindow() {
	if a.windowVisible.Load() {
		a.HideWindow()
	} else {
		a.ShowWindow()
	}
}

func (a *App) OpenDevtools() {
	// Devtools is enabled via -devtools build flag in Wails (F12 / Ctrl+Shift+I).
}

func (a *App) RestartApp() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command("cmd", "/c", fmt.Sprintf(`ping -n 3 127.0.0.1 >nul & start "" "%s"`, exe))
	cmd.Dir = filepath.Dir(exe)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	if err := cmd.Start(); err != nil {
		return err
	}
	os.Exit(0)
	return nil
}

func (a *App) ReadClipboardMap(hash string) *string {
	return win32.ReadClipboardMap(hash)
}

func (a *App) AppDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func (a *App) isPortable() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	// Never overwrite wails dev temporary binary
	if strings.HasSuffix(strings.ToLower(filepath.Base(exe)), "-dev.exe") {
		return false
	}
	return true
}

func (a *App) Capabilities() Capabilities {
	portable := a.isPortable()
	return Capabilities{
		SelfUpdate:     false,
		PortableUpdate: portable,
	}
}

func (a *App) DisplayResolutions() []win32.Resolution {
	res := win32.DisplayResolutions()
	if res == nil {
		return []win32.Resolution{}
	}
	return res
}

func (a *App) OpenExternal(target string) error {
	return win32.OpenExternal(target)
}

func (a *App) GetStartupDeepLinks() []string {
	a.deepLinkMu.Lock()
	defer a.deepLinkMu.Unlock()
	if len(a.startupDeepLinks) == 0 {
		return []string{}
	}
	out := append([]string(nil), a.startupDeepLinks...)
	a.startupDeepLinks = nil
	return out
}

func (a *App) CenterWindow() {
	if a.ctx != nil {
		wailsRuntime.WindowCenter(a.ctx)
	}
}

func (a *App) WindowMinimize() {
	if a.ctx != nil {
		wailsRuntime.WindowMinimise(a.ctx)
	}
}

func (a *App) WindowUnminimize() {
	if a.ctx != nil {
		wailsRuntime.WindowUnminimise(a.ctx)
	}
}

func (a *App) WindowToggleMaximize() {
	if a.ctx != nil {
		wailsRuntime.WindowToggleMaximise(a.ctx)
	}
}

func (a *App) WindowIsMaximized() bool {
	if a.ctx == nil {
		return false
	}
	return wailsRuntime.WindowIsMaximised(a.ctx)
}

func (a *App) WindowClose() {
	if a.ctx == nil {
		return
	}
	wailsRuntime.Quit(a.ctx)
}

func toWailsFilters(filters []DialogFilter) []wailsRuntime.FileFilter {
	if len(filters) == 0 {
		return nil
	}
	out := make([]wailsRuntime.FileFilter, 0, len(filters))
	for _, f := range filters {
		patterns := make([]string, 0, len(f.Extensions))
		for _, ext := range f.Extensions {
			ext = strings.TrimPrefix(strings.TrimSpace(ext), ".")
			if ext == "" || ext == "*" {
				patterns = append(patterns, "*.*")
			} else {
				patterns = append(patterns, "*."+ext)
			}
		}
		out = append(out, wailsRuntime.FileFilter{
			DisplayName: f.Name,
			Pattern:     strings.Join(patterns, ";"),
		})
	}
	return out
}

func (a *App) DialogOpen(opts OpenDialogOptions) (any, error) {
	if a.ctx == nil {
		return nil, fmt.Errorf("context not ready")
	}
	if opts.Directory {
		dir, err := wailsRuntime.OpenDirectoryDialog(a.ctx, wailsRuntime.OpenDialogOptions{
			Title:            opts.Title,
			DefaultDirectory: opts.DefaultPath,
		})
		if err != nil || dir == "" {
			return nil, err
		}
		return dir, nil
	}
	wOpts := wailsRuntime.OpenDialogOptions{
		Title:            opts.Title,
		DefaultDirectory: opts.DefaultPath,
		Filters:          toWailsFilters(opts.Filters),
	}
	if opts.Multiple {
		paths, err := wailsRuntime.OpenMultipleFilesDialog(a.ctx, wOpts)
		if err != nil || len(paths) == 0 {
			return nil, err
		}
		return paths, nil
	}
	path, err := wailsRuntime.OpenFileDialog(a.ctx, wOpts)
	if err != nil || path == "" {
		return nil, err
	}
	return path, nil
}

func (a *App) DialogSave(opts SaveDialogOptions) (*string, error) {
	if a.ctx == nil {
		return nil, fmt.Errorf("context not ready")
	}
	defaultDir := ""
	defaultFilename := ""
	if opts.DefaultPath != "" {
		if st, err := os.Stat(opts.DefaultPath); err == nil && st.IsDir() {
			defaultDir = opts.DefaultPath
		} else {
			defaultDir = filepath.Dir(opts.DefaultPath)
			defaultFilename = filepath.Base(opts.DefaultPath)
		}
	}
	path, err := wailsRuntime.SaveFileDialog(a.ctx, wailsRuntime.SaveDialogOptions{
		Title:            opts.Title,
		DefaultDirectory: defaultDir,
		DefaultFilename:  defaultFilename,
		Filters:          toWailsFilters(opts.Filters),
	})
	if err != nil || path == "" {
		return nil, err
	}
	return &path, nil
}
