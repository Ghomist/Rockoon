//go:build windows

package win32

import (
	"sort"
	"unsafe"
)

type Resolution struct {
	Width  uint32 `json:"width"`
	Height uint32 `json:"height"`
}

var procEnumDisplaySettingsW = user32.NewProc("EnumDisplaySettingsW")

// devModeW matches Win32 DEVMODEW (220 bytes on Windows).
type devModeW struct {
	dmDeviceName       [32]uint16
	dmSpecVersion      uint16
	dmDriverVersion    uint16
	dmSize             uint16
	dmDriverExtra      uint16
	dmFields           uint32
	dmPositionX        int32
	dmPositionY        int32
	dmDisplayOrient    uint32
	dmDisplayFixedOut  uint32
	dmColor            int16
	dmDuplex           int16
	dmYResolution      int16
	dmTTOption         int16
	dmCollate          int16
	dmFormName         [32]uint16
	dmLogPixels        uint16
	dmBitsPerPel       uint32
	dmPelsWidth        uint32
	dmPelsHeight       uint32
	dmDisplayFlags     uint32
	dmDisplayFrequency uint32
	dmICMMethod        uint32
	dmICMIntent        uint32
	dmMediaType        uint32
	dmDitherType       uint32
	dmReserved1        uint32
	dmReserved2        uint32
	dmPanningWidth     uint32
	dmPanningHeight    uint32
}

// DisplayResolutions enumerates supported display modes >= 640x480, deduplicated descending.
func DisplayResolutions() []Resolution {
	seen := make(map[Resolution]struct{})
	var out []Resolution
	for i := uint32(0); ; i++ {
		var mode devModeW
		mode.dmSize = uint16(unsafe.Sizeof(mode))
		r, _, _ := procEnumDisplaySettingsW.Call(0, uintptr(i), uintptr(unsafe.Pointer(&mode)))
		if r == 0 {
			break
		}
		if mode.dmPelsWidth < 640 || mode.dmPelsHeight < 480 {
			continue
		}
		res := Resolution{Width: mode.dmPelsWidth, Height: mode.dmPelsHeight}
		if _, ok := seen[res]; !ok {
			seen[res] = struct{}{}
			out = append(out, res)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Width != out[j].Width {
			return out[i].Width > out[j].Width
		}
		return out[i].Height > out[j].Height
	})
	return out
}
