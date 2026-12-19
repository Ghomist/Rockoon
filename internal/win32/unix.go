//go:build !windows

package win32

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
)

// HideWindow is a no-op on non-Windows platforms.
func HideWindow(_ *exec.Cmd) {}

// DisplayResolutions returns empty on macOS/Linux (game runs via Wine; frontend falls back to standard modes).
func DisplayResolutions() []Resolution {
	return []Resolution{}
}

// ReadClipboardMap reads text from macOS clipboard (pbpaste), checks the first 16 hex chars of SHA-256,
// and clears the clipboard on match.
func ReadClipboardMap(wantHash string) *string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	out, err := exec.Command("/usr/bin/pbpaste").Output()
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(out))
	if trimmed == "" {
		return nil
	}
	sum := sha256.Sum256([]byte(trimmed))
	got := hex.EncodeToString(sum[:8])
	if !strings.EqualFold(got, strings.TrimSpace(wantHash)) {
		return nil
	}
	clearCmd := exec.Command("/usr/bin/pbcopy")
	clearCmd.Stdin = strings.NewReader("")
	_ = clearCmd.Run()
	return &trimmed
}

// WindowsSystemProxy reads the OS system proxy on macOS via `scutil --proxy`.
func WindowsSystemProxy() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	out, err := exec.Command("/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return ""
	}
	kv := make(map[string]string)
	for _, line := range strings.Split(string(out), "\n") {
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		kv[strings.TrimSpace(k)] = strings.TrimSpace(v)
	}
	if kv["HTTPSEnable"] == "1" && kv["HTTPSProxy"] != "" && kv["HTTPSPort"] != "" {
		return fmt.Sprintf("http://%s:%s", kv["HTTPSProxy"], kv["HTTPSPort"])
	}
	if kv["HTTPEnable"] == "1" && kv["HTTPProxy"] != "" && kv["HTTPPort"] != "" {
		return fmt.Sprintf("http://%s:%s", kv["HTTPProxy"], kv["HTTPPort"])
	}
	if kv["SOCKSEnable"] == "1" && kv["SOCKSProxy"] != "" && kv["SOCKSPort"] != "" {
		return fmt.Sprintf("socks5://%s:%s", kv["SOCKSProxy"], kv["SOCKSPort"])
	}
	return ""
}

// RegisterDeepLinkScheme is handled via Info.plist CFBundleURLTypes on macOS.
func RegisterDeepLinkScheme(_ string) error {
	return nil
}

// BlenderRegistryInstallDirs is Windows-only.
func BlenderRegistryInstallDirs() []string {
	return nil
}

func FindOwnMainWindow(_ uint32) uintptr { return 0 }
func FlashWindowAttention(_ uintptr)     {}
func RaiseWindowByPID(_ uint32) bool     { return false }

// OpenExternal opens a URL or file with the platform default handler.
func OpenExternal(target string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("/usr/bin/open", target).Start()
	}
	return exec.Command("xdg-open", target).Start()
}

// WorkArea is unknown on macOS here; the window keeps its default size.
func WorkArea() (int, int) { return 0, 0 }
