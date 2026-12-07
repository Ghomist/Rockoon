//go:build windows

package win32

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	user32               = windows.NewLazySystemDLL("user32.dll")
	shell32              = windows.NewLazySystemDLL("shell32.dll")
	kernel32             = windows.NewLazySystemDLL("kernel32.dll")
	procEnumWindows      = user32.NewProc("EnumWindows")
	procGetWindowThreadP = user32.NewProc("GetWindowThreadProcessId")
	procIsWindowVisible  = user32.NewProc("IsWindowVisible")
	procGetWindowTextW   = user32.NewProc("GetWindowTextW")
	procFlashWindowEx    = user32.NewProc("FlashWindowEx")
	procGetForegroundWin = user32.NewProc("GetForegroundWindow")
	procSetForegroundWin = user32.NewProc("SetForegroundWindow")
	procBringWindowToTop = user32.NewProc("BringWindowToTop")
	procShowWindow       = user32.NewProc("ShowWindow")
	procIsIconic         = user32.NewProc("IsIconic")
	procShellExecuteW    = shell32.NewProc("ShellExecuteW")
)

// RegisterDeepLinkScheme registers HKCU\Software\Classes\<scheme> pointing to the current exe.
func RegisterDeepLinkScheme(scheme string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	basePath := `Software\Classes\` + scheme
	k, _, err := registry.CreateKey(registry.CURRENT_USER, basePath, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	_ = k.SetStringValue("", "URL:Rockoon Protocol")
	_ = k.SetStringValue("URL Protocol", "")

	iconKey, _, err := registry.CreateKey(registry.CURRENT_USER, basePath+`\DefaultIcon`, registry.SET_VALUE)
	if err == nil {
		_ = iconKey.SetStringValue("", fmt.Sprintf(`"%s",0`, exe))
		iconKey.Close()
	}

	cmdKey, _, err := registry.CreateKey(registry.CURRENT_USER, basePath+`\shell\open\command`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer cmdKey.Close()
	return cmdKey.SetStringValue("", fmt.Sprintf(`"%s" "%%1"`, exe))
}

// WindowsSystemProxy reads IE/WinINET static proxy settings from HKCU.
func WindowsSystemProxy() string {
	k, err := registry.OpenKey(
		registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
		registry.QUERY_VALUE,
	)
	if err != nil {
		return ""
	}
	defer k.Close()

	enabled, _, err := k.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return ""
	}
	raw, _, err := k.GetStringValue("ProxyServer")
	if err != nil {
		return ""
	}
	return pickProxyEntry(raw)
}

func pickProxyEntry(raw string) string {
	stripScheme := func(addr string) string {
		addr = strings.TrimSpace(addr)
		if _, rest, ok := strings.Cut(addr, "://"); ok {
			return rest
		}
		return addr
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "=") {
		return "http://" + stripScheme(raw)
	}
	var httpsAddr, httpAddr, socksAddr string
	for _, part := range strings.Split(raw, ";") {
		scheme, addr, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		scheme = strings.ToLower(strings.TrimSpace(scheme))
		addr = stripScheme(addr)
		if addr == "" {
			continue
		}
		switch scheme {
		case "https":
			httpsAddr = "http://" + addr
		case "http":
			httpAddr = "http://" + addr
		case "socks", "socks4", "socks4a", "socks5":
			socksAddr = scheme + "://" + addr
		}
	}
	if httpsAddr != "" {
		return httpsAddr
	}
	if httpAddr != "" {
		return httpAddr
	}
	return socksAddr
}

// BlenderRegistryInstallDirs returns InstallLocation entries for Blender in Uninstall keys.
func BlenderRegistryInstallDirs() []string {
	type view struct {
		root   registry.Key
		access uint32
	}
	views := []view{
		{registry.LOCAL_MACHINE, registry.READ | registry.WOW64_64KEY},
		{registry.LOCAL_MACHINE, registry.READ | registry.WOW64_32KEY},
		{registry.CURRENT_USER, registry.READ},
	}
	const uninstallPath = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
	var out []string
	for _, v := range views {
		k, err := registry.OpenKey(v.root, uninstallPath, v.access)
		if err != nil {
			continue
		}
		names, err := k.ReadSubKeyNames(-1)
		if err == nil {
			for _, name := range names {
				sub, err := registry.OpenKey(k, name, v.access)
				if err != nil {
					continue
				}
				disp, _, err1 := sub.GetStringValue("DisplayName")
				loc, _, err2 := sub.GetStringValue("InstallLocation")
				sub.Close()
				if err1 == nil && strings.HasPrefix(disp, "Blender") && err2 == nil && loc != "" {
					out = append(out, filepath.Clean(loc))
				}
			}
		}
		k.Close()
	}
	return out
}

// FindOwnMainWindow returns the top-level HWND belonging to the current process (or given PID).
func FindOwnMainWindow(pid uint32) uintptr {
	if pid == 0 {
		pid = uint32(os.Getpid())
	}
	var found uintptr
	var fallback uintptr
	cb := syscall.NewCallback(func(hwnd uintptr, lparam uintptr) uintptr {
		var wpid uint32
		procGetWindowThreadP.Call(hwnd, uintptr(unsafe.Pointer(&wpid)))
		if wpid != pid {
			return 1
		}
		var title [128]uint16
		n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis != 0 && n > 0 {
			found = hwnd
			return 0
		}
		if fallback == 0 && n > 0 {
			fallback = hwnd
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	if found != 0 {
		return found
	}
	return fallback
}

type flashWInfo struct {
	cbSize    uint32
	hwnd      uintptr
	dwFlags   uint32
	uCount    uint32
	dwTimeout uint32
}

// FlashWindowAttention flashes the taskbar button if the window is not foreground.
func FlashWindowAttention(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	fg, _, _ := procGetForegroundWin.Call()
	if fg == hwnd {
		return
	}
	info := flashWInfo{
		cbSize:  uint32(unsafe.Sizeof(flashWInfo{})),
		hwnd:    hwnd,
		dwFlags: 0x00000003 | 0x0000000C, // FLASHW_ALL | FLASHW_TIMERNOFG
		uCount:  3,
	}
	procFlashWindowEx.Call(uintptr(unsafe.Pointer(&info)))
}

// RaiseWindowByPID restores and brings a window of pid to the foreground.
func RaiseWindowByPID(pid uint32) bool {
	hwnd := FindOwnMainWindow(pid)
	if hwnd == 0 {
		return false
	}
	iconic, _, _ := procIsIconic.Call(hwnd)
	if iconic != 0 {
		procShowWindow.Call(hwnd, 9) // SW_RESTORE
	} else {
		procShowWindow.Call(hwnd, 5) // SW_SHOW
	}
	procBringWindowToTop.Call(hwnd)
	procSetForegroundWin.Call(hwnd)
	return true
}

// OpenExternal opens a URL or file with the default Windows handler.
func OpenExternal(target string) error {
	verb, _ := syscall.UTF16PtrFromString("open")
	file, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	r, _, _ := procShellExecuteW.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(file)), 0, 0, 1)
	if r <= 32 {
		return fmt.Errorf("ShellExecuteW failed with code %d", r)
	}
	return nil
}
