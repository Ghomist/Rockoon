//go:build windows

package win32

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	procOpenClipboard    = user32.NewProc("OpenClipboard")
	procCloseClipboard   = user32.NewProc("CloseClipboard")
	procGetClipboardData = user32.NewProc("GetClipboardData")
	procEmptyClipboard   = user32.NewProc("EmptyClipboard")
	procGlobalLock       = kernel32.NewProc("GlobalLock")
	procGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
)

const cfUnicodeText = 13

// ReadClipboardMap reads UTF-16 text from clipboard, checks first 16 hex chars of SHA-256 against hash,
// and clears the clipboard on match.
func ReadClipboardMap(wantHash string) *string {
	hwnd := FindOwnMainWindow(0)
	opened := false
	for i := 0; i < 10; i++ {
		r, _, _ := procOpenClipboard.Call(hwnd)
		if r != 0 {
			opened = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !opened {
		return nil
	}
	defer procCloseClipboard.Call()

	h, _, _ := procGetClipboardData.Call(cfUnicodeText)
	if h == 0 {
		return nil
	}
	ptr, _, _ := procGlobalLock.Call(h)
	if ptr == 0 {
		return nil
	}
	text := windows.UTF16PtrToString((*uint16)(unsafe.Pointer(ptr)))
	procGlobalUnlock.Call(h)

	trimmed := strings.TrimSpace(text)
	sum := sha256.Sum256([]byte(trimmed))
	got := hex.EncodeToString(sum[:8])
	if !strings.EqualFold(got, strings.TrimSpace(wantHash)) {
		return nil
	}
	procEmptyClipboard.Call()
	return &trimmed
}
