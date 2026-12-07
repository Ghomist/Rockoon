//go:build windows

package app

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"github.com/syndtr/goleveldb/leveldb"
	"github.com/syndtr/goleveldb/leveldb/opt"
)

const legacyTauriPrefKeySuffix = "\x00\x01rockoon-pref"

// readLegacyTauriPref tries to read `rockoon-pref` JSON from Tauri 2.x's WebView2
// Local Storage LevelDB (`%LOCALAPPDATA%\com.ghomist.rockoon\EBWebView\Default\Local Storage\leveldb`)
// so users upgrading from 2.x seamlessly keep their game instance path, theme,
// proxy, playtime, and settings without ever modifying or locking Tauri's files.
func readLegacyTauriPref() string {
	localAppData := os.Getenv("LOCALAPPDATA")
	if localAppData == "" {
		return ""
	}
	candidates := []string{
		filepath.Join(localAppData, "com.ghomist.rockoon", "EBWebView", "Default", "Local Storage", "leveldb"),
		filepath.Join(localAppData, "com.ghomist.rockoon.lite", "EBWebView", "Default", "Local Storage", "leveldb"),
	}
	for _, dir := range candidates {
		if raw := readChromiumLocalStoragePref(dir); raw != "" {
			return raw
		}
	}
	return ""
}

func readChromiumLocalStoragePref(leveldbDir string) string {
	entries, err := os.ReadDir(leveldbDir)
	if err != nil {
		return ""
	}

	// Copy LevelDB files (skipping LOCK) into a temp directory so we never conflict
	// with or mutate Tauri's WebView2 storage directory.
	tmpDir, err := os.MkdirTemp("", "rockoon-tauri-migrate-*")
	if err != nil {
		return ""
	}
	defer os.RemoveAll(tmpDir)

	copiedAny := false
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.EqualFold(name, "LOCK") {
			continue
		}
		src := filepath.Join(leveldbDir, name)
		dst := filepath.Join(tmpDir, name)
		if copyFileBestEffort(src, dst) {
			copiedAny = true
		}
	}
	if !copiedAny {
		return ""
	}

	db, err := leveldb.OpenFile(tmpDir, &opt.Options{
		ReadOnly:       true,
		ErrorIfMissing: true,
	})
	if err != nil {
		return ""
	}
	defer db.Close()

	// Exact known Tauri 2.x origins first.
	preferredKeys := [][]byte{
		[]byte("_http://tauri.localhost" + legacyTauriPrefKeySuffix),
		[]byte("_https://tauri.localhost" + legacyTauriPrefKeySuffix),
	}
	for _, key := range preferredKeys {
		if val, err := db.Get(key, nil); err == nil {
			if decoded := decodeChromiumLocalStorageValue(val); isValidJSONObject(decoded) {
				return decoded
			}
		}
	}

	// Fallback: scan any origin key ending with `\x00\x01rockoon-pref`.
	suffix := []byte(legacyTauriPrefKeySuffix)
	iter := db.NewIterator(nil, nil)
	defer iter.Release()
	for iter.Next() {
		if bytes.HasSuffix(iter.Key(), suffix) {
			if decoded := decodeChromiumLocalStorageValue(iter.Value()); isValidJSONObject(decoded) {
				return decoded
			}
		}
	}
	return ""
}

// decodeChromiumLocalStorageValue decodes Chromium's LevelDB LocalStorage value:
//   - prefix 0x01: 8-bit Latin-1 / UTF-8 string
//   - prefix 0x00: UTF-16LE string
func decodeChromiumLocalStorageValue(val []byte) string {
	if len(val) == 0 {
		return ""
	}
	switch val[0] {
	case 0x01:
		return strings.TrimSpace(string(val[1:]))
	case 0x00:
		payload := val[1:]
		if len(payload)%2 != 0 {
			payload = payload[:len(payload)-1]
		}
		u16 := make([]uint16, len(payload)/2)
		for i := range u16 {
			u16[i] = binary.LittleEndian.Uint16(payload[i*2 : i*2+2])
		}
		return strings.TrimSpace(string(utf16.Decode(u16)))
	default:
		return strings.TrimSpace(string(val))
	}
}

func isValidJSONObject(s string) bool {
	if len(s) < 2 || s[0] != '{' || !json.Valid([]byte(s)) {
		return false
	}
	var m map[string]any
	return json.Unmarshal([]byte(s), &m) == nil && len(m) > 0
}

func copyFileBestEffort(src, dst string) bool {
	in, err := os.Open(src)
	if err != nil {
		return false
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return false
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	return copyErr == nil && closeErr == nil
}
