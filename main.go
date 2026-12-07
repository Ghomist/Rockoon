package main

import (
	"embed"
	"log"
	"os"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"

	"rockoon/internal/app"
)

//go:embed all:dist
var distAssets embed.FS

func main() {
	a := app.NewApp(os.Args[1:])

	err := wails.Run(&options.App{
		Title:            "Rockoon",
		Width:            1200,
		Height:           750,
		MinWidth:         1000,
		MinHeight:        600,
		Frameless:        true,
		WindowStartState: options.Normal,
		BackgroundColour: &options.RGBA{R: 18, G: 18, B: 20, A: 255},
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
		},
	})
	if err != nil {
		log.Fatal(err)
	}
}
