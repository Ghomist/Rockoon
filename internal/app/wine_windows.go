//go:build windows

package app

import "fmt"

func (a *App) WineStatus() WineStatus { return WineStatus{} }

func (a *App) InstallWine(_ bool) (WineStatus, error) {
	return WineStatus{}, fmt.Errorf("Windows 不需要 Wine")
}

func (a *App) InstallRosetta() error {
	return fmt.Errorf("Windows 不需要 Rosetta")
}

func (a *App) PrepareWinePrefix() (WineStatus, error) {
	return WineStatus{}, nil
}

func (a *App) ResetWinePrefix() (WineStatus, error) {
	return WineStatus{}, nil
}

func (a *App) SetCustomWine(_ *string) (WineStatus, error) {
	return WineStatus{}, nil
}

func (a *App) OpenWineConfig() error {
	return fmt.Errorf("Windows 不需要 Wine")
}
