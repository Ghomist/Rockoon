package main

import (
	"embed"
	"log"
	"os"
	"path/filepath"
	"runtime"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	"github.com/wailsapp/wails/v2/pkg/options/windows"

	"rockoon/internal/app"
	"rockoon/internal/win32"
)

//go:embed all:dist
var distAssets embed.FS

// resolveWebviewDataDir returns a fixed, exe-path-independent and exe-name-independent
// WebView2 user data folder on Windows so moving or renaming the portable single-file executable
// anywhere on the system always shares the exact same settings & localStorage.
func resolveWebviewDataDir() string {
	if runtime.GOOS != "windows" {
		return ""
	}
	if override := os.Getenv("WEBVIEW2_USER_DATA_FOLDER"); override != "" {
		_ = os.MkdirAll(override, 0o755)
		return override
	}
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		if cfgDir, err := os.UserConfigDir(); err == nil {
			base = cfgDir
		}
	}
	if base == "" {
		return ""
	}
	dir := filepath.Join(base, "Rockoon", "WebView2")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

// windowSize: 默认 1320×860（侧栏项多了，原来的 1200×750 偏挤），但不超过屏幕工作区的 92%，
// 小屏 / 高缩放比例下也能完整放下。
func windowSize() (int, int) {
	w, h := 1320, 860
	if aw, ah := win32.WorkArea(); aw > 0 && ah > 0 {
		w = min(w, aw*92/100)
		h = min(h, ah*92/100)
	}
	return max(w, 1000), max(h, 600)
}

func main() {
	a := app.NewApp(os.Args[1:])
	width, height := windowSize()

	err := wails.Run(&options.App{
		Title:            "Rockoon",
		Width:            width,
		Height:           height,
		MinWidth:         1000,
		MinHeight:        600,
		Frameless:        runtime.GOOS == "windows",
		WindowStartState: options.Normal,
		BackgroundColour: &options.RGBA{R: 22, G: 24, B: 29, A: 255},
		AssetServer: &assetserver.Options{
			Assets:  distAssets,
			Handler: a.AssetHandler(),
		},
		DragAndDrop: &options.DragAndDrop{
			EnableFileDrop:     true,
			DisableWebViewDrop: false,
		},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "com.ghomist.rockoon",
			OnSecondInstanceLaunch: func(data options.SecondInstanceData) {
				a.OnSecondInstanceLaunch(data.Args)
			},
		},
		OnStartup: a.Startup,
		Bind: []interface{}{
			a,
		},
		Windows: &windows.Options{
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
			DisableWindowIcon:    false,
			WebviewUserDataPath:  resolveWebviewDataDir(),
		},
		Mac: &mac.Options{
			TitleBar:             mac.TitleBarHiddenInset(),
			Appearance:           mac.DefaultAppearance,
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
			About: &mac.AboutInfo{
				Title:   "Rockoon",
				Message: "All-in-One Ballance Game Launcher",
			},
			OnUrlOpen: a.OnUrlOpen,
		},
	})
	if err != nil {
		log.Fatal(err)
	}
}
