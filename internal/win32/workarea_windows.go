//go:build windows

package win32

import "unsafe"

var (
	procSystemParametersInfoW = user32.NewProc("SystemParametersInfoW")
	procGetDpiForSystem       = user32.NewProc("GetDpiForSystem")
)

// WorkArea returns the primary monitor's work area (screen minus taskbar) in
// logical pixels (DIPs, the unit window sizes are given in). 0, 0 when unknown.
func WorkArea() (int, int) {
	var r struct{ left, top, right, bottom int32 }
	const spiGetWorkArea = 0x0030
	if ok, _, _ := procSystemParametersInfoW.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&r)), 0); ok == 0 {
		return 0, 0
	}
	dpi := uintptr(96)
	if procGetDpiForSystem.Find() == nil {
		if d, _, _ := procGetDpiForSystem.Call(); d > 0 {
			dpi = d
		}
	}
	return int(r.right-r.left) * 96 / int(dpi), int(r.bottom-r.top) * 96 / int(dpi)
}
