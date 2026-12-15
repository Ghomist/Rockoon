//go:build windows

package win32

// 录音设备列表与麦克风电平检测（游戏录制页用）。直接调 WASAPI 的 COM 接口，不引第三方库。
// 设备 ID 与 RockoonIO 里 IMMDeviceEnumerator::GetDevice 用的是同一个字符串。

import (
	"errors"
	"fmt"
	"math"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	clsidMMDeviceEnumerator = windows.GUID{Data1: 0xBCDE0395, Data2: 0xE52F, Data3: 0x467C, Data4: [8]byte{0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}}
	iidIMMDeviceEnumerator  = windows.GUID{Data1: 0xA95664D2, Data2: 0x9614, Data3: 0x4F35, Data4: [8]byte{0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}}
	iidIAudioClient         = windows.GUID{Data1: 0x1CB9AD4C, Data2: 0xDBFA, Data3: 0x4C32, Data4: [8]byte{0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}}
	iidIAudioMeterInfo      = windows.GUID{Data1: 0xC02216F6, Data2: 0x8C67, Data3: 0x4B5B, Data4: [8]byte{0x9D, 0x00, 0xD0, 0x08, 0xE7, 0x3E, 0x00, 0x64}}
	pkeyDeviceFriendlyName  = propertyKey{fmtid: windows.GUID{Data1: 0xA45C254E, Data2: 0xDF1C, Data3: 0x4EFD, Data4: [8]byte{0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0}}, pid: 14}
	modole32                = windows.NewLazySystemDLL("ole32.dll")
	procCoCreateInstance    = modole32.NewProc("CoCreateInstance")
	procPropVariantClear    = modole32.NewProc("PropVariantClear")
	procCoTaskMemFree       = modole32.NewProc("CoTaskMemFree")
)

type propertyKey struct {
	fmtid windows.GUID
	pid   uint32
}

const (
	eCapture           = 1
	eConsole           = 0
	deviceStateActive  = 1
	clsctxAll          = 0x17
	stgmRead           = 0
	audclntSharemodeSh = 0
)

// AudioDevice is one active recording endpoint.
type AudioDevice struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Default bool   `json:"default"`
}

// comObj is a COM interface pointer (first field = vtable).
type comObj = *comIface

type comIface struct{ vtbl *[64]uintptr }

func call(o comObj, index int, args ...uintptr) uintptr {
	r, _, _ := syscall.SyscallN(o.vtbl[index], append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)...)
	return r
}

func release(o comObj) {
	if o != nil {
		call(o, 2)
	}
}

func hr(r uintptr, what string) error {
	if int32(r) < 0 {
		return fmt.Errorf("%s 失败 (0x%08X)", what, uint32(r))
	}
	return nil
}

// withCOM runs fn on a locked OS thread with COM (MTA) initialised.
func withCOM(fn func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	err := windows.CoInitializeEx(0, windows.COINIT_MULTITHREADED)
	switch {
	case err == nil || errors.Is(err, syscall.Errno(1)): // S_OK / S_FALSE：要配对 CoUninitialize
		defer windows.CoUninitialize()
	case errors.Is(err, syscall.Errno(0x80010106)): // RPC_E_CHANGED_MODE：这个线程已是 STA，照样能用
	default:
		return fmt.Errorf("初始化 COM 失败: %w", err)
	}
	return fn()
}

func newEnumerator() (comObj, error) {
	var en comObj
	r, _, _ := procCoCreateInstance.Call(
		uintptr(unsafe.Pointer(&clsidMMDeviceEnumerator)), 0, clsctxAll,
		uintptr(unsafe.Pointer(&iidIMMDeviceEnumerator)), uintptr(unsafe.Pointer(&en)))
	if err := hr(r, "创建音频设备枚举器"); err != nil {
		return nil, err
	}
	return en, nil
}

func deviceID(dev comObj) string {
	var p *uint16
	if call(dev, 5, uintptr(unsafe.Pointer(&p))) != 0 || p == nil { // IMMDevice::GetId
		return ""
	}
	defer procCoTaskMemFree.Call(uintptr(unsafe.Pointer(p)))
	return windows.UTF16PtrToString(p)
}

func deviceName(dev comObj) string {
	var store comObj
	if call(dev, 4, stgmRead, uintptr(unsafe.Pointer(&store))) != 0 { // OpenPropertyStore
		return ""
	}
	defer release(store)
	var pv [24]byte // PROPVARIANT
	if call(store, 5, uintptr(unsafe.Pointer(&pkeyDeviceFriendlyName)), uintptr(unsafe.Pointer(&pv[0]))) != 0 {
		return ""
	}
	defer procPropVariantClear.Call(uintptr(unsafe.Pointer(&pv[0])))
	if *(*uint16)(unsafe.Pointer(&pv[0])) != 31 { // VT_LPWSTR
		return ""
	}
	return windows.UTF16PtrToString(*(**uint16)(unsafe.Pointer(&pv[8])))
}

// ListCaptureDevices lists the active recording devices; the system default comes first.
func ListCaptureDevices() ([]AudioDevice, error) {
	out := []AudioDevice{}
	err := withCOM(func() error {
		en, err := newEnumerator()
		if err != nil {
			return err
		}
		defer release(en)

		defID := ""
		var def comObj
		if call(en, 4, eCapture, eConsole, uintptr(unsafe.Pointer(&def))) == 0 { // GetDefaultAudioEndpoint
			defID = deviceID(def)
			release(def)
		}

		var coll comObj
		if err := hr(call(en, 3, eCapture, deviceStateActive, uintptr(unsafe.Pointer(&coll))), "列出录音设备"); err != nil {
			return err
		}
		defer release(coll)
		var count uint32
		call(coll, 3, uintptr(unsafe.Pointer(&count)))
		for i := uint32(0); i < count; i++ {
			var dev comObj
			if call(coll, 4, uintptr(i), uintptr(unsafe.Pointer(&dev))) != 0 {
				continue
			}
			d := AudioDevice{ID: deviceID(dev), Name: deviceName(dev)}
			release(dev)
			if d.ID == "" {
				continue
			}
			d.Default = d.ID == defID
			if d.Default {
				out = append([]AudioDevice{d}, out...)
			} else {
				out = append(out, d)
			}
		}
		return nil
	})
	return out, err
}

// ── 电平检测 ───────────────────────────────────────────────
// 打开一路共享模式的采集流（不读数据，只为让端点的电平表动起来），每 50 ms 读一次峰值。
// 前端轮询 MicLevel；超过 5 秒没人问就自动关掉，页面切走 / 崩了也不会一直占着麦克风。

var meter struct {
	sync.Mutex
	stop     chan struct{}
	peak     float64
	lastPoll time.Time
	err      error
}

// StartMicMeter starts (or restarts) monitoring the given device ("" = default).
func StartMicMeter(id string) error {
	StopMicMeter()
	ready := make(chan error, 1)
	stop := make(chan struct{})
	meter.Lock()
	meter.stop = stop
	meter.peak = 0
	meter.err = nil
	meter.lastPoll = time.Now()
	meter.Unlock()

	go func() {
		err := withCOM(func() error {
			en, err := newEnumerator()
			if err != nil {
				return err
			}
			defer release(en)
			var dev comObj
			if id != "" {
				p, _ := windows.UTF16PtrFromString(id)
				call(en, 5, uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&dev))) // GetDevice
			}
			if dev == nil {
				if err := hr(call(en, 4, eCapture, eConsole, uintptr(unsafe.Pointer(&dev))), "打开默认麦克风"); err != nil {
					return err
				}
			}
			defer release(dev)

			var client comObj
			if err := hr(call(dev, 3, uintptr(unsafe.Pointer(&iidIAudioClient)), clsctxAll, 0, uintptr(unsafe.Pointer(&client))), "打开麦克风"); err != nil {
				return err
			}
			defer release(client)
			var format uintptr
			if err := hr(call(client, 8, uintptr(unsafe.Pointer(&format))), "读取麦克风格式"); err != nil { // GetMixFormat
				return err
			}
			defer procCoTaskMemFree.Call(format)
			if err := hr(call(client, 3, audclntSharemodeSh, 0, 10_000_000, 0, format, 0), "初始化麦克风"); err != nil {
				return err
			}
			var m comObj
			if err := hr(call(dev, 3, uintptr(unsafe.Pointer(&iidIAudioMeterInfo)), clsctxAll, 0, uintptr(unsafe.Pointer(&m))), "打开电平表"); err != nil {
				return err
			}
			defer release(m)
			if err := hr(call(client, 10), "启动麦克风"); err != nil { // Start
				return err
			}
			defer call(client, 11) // Stop
			ready <- nil

			tick := time.NewTicker(50 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-stop:
					return nil
				case <-tick.C:
				}
				var peak float32
				call(m, 3, uintptr(unsafe.Pointer(&peak))) // GetPeakValue
				meter.Lock()
				meter.peak = math.Max(float64(peak), meter.peak*0.85) // 峰值保持一会儿，界面上不闪
				idle := time.Since(meter.lastPoll) > 5*time.Second
				meter.Unlock()
				if idle {
					return nil
				}
			}
		})
		if err != nil {
			meter.Lock()
			meter.err = err
			meter.Unlock()
			select {
			case ready <- err:
			default:
			}
		}
	}()

	select {
	case err := <-ready:
		return err
	case <-time.After(3 * time.Second):
		return errors.New("打开麦克风超时")
	}
}

// MicLevel returns the current peak (0..1) of the running meter.
func MicLevel() (float64, error) {
	meter.Lock()
	defer meter.Unlock()
	meter.lastPoll = time.Now()
	return meter.peak, meter.err
}

func StopMicMeter() {
	meter.Lock()
	defer meter.Unlock()
	if meter.stop != nil {
		close(meter.stop)
		meter.stop = nil
	}
	meter.peak = 0
}
