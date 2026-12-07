//go:build windows

package app

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf16"

	"github.com/syndtr/goleveldb/leveldb"
)

func TestReadChromiumLocalStoragePrefUTF8AndUTF16(t *testing.T) {
	// 1. UTF-8 (0x01 prefix)
	dir1 := t.TempDir()
	db1, err := leveldb.OpenFile(dir1, nil)
	if err != nil {
		t.Fatalf("open leveldb1: %v", err)
	}
	want1 := `{"instancePath":"D:\\Ballance","theme":"dark","playtime":1234}`
	if err := db1.Put([]byte("_http://tauri.localhost\x00\x01rockoon-pref"), append([]byte{0x01}, []byte(want1)...), nil); err != nil {
		t.Fatalf("put1: %v", err)
	}
	_ = db1.Close()

	got1 := readChromiumLocalStoragePref(dir1)
	if got1 != want1 {
		t.Fatalf("UTF-8 pref = %q, want %q", got1, want1)
	}

	// 2. UTF-16LE (0x00 prefix, used by Chromium when value contains CJK/non-Latin1)
	dir2 := t.TempDir()
	db2, err := leveldb.OpenFile(dir2, nil)
	if err != nil {
		t.Fatalf("open leveldb2: %v", err)
	}
	want2 := `{"instancePath":"D:\\游戏\\Ballance","language":"zh"}`
	encoded := utf16.Encode([]rune(want2))
	buf := make([]byte, 1+len(encoded)*2)
	buf[0] = 0x00
	for i, u := range encoded {
		binary.LittleEndian.PutUint16(buf[1+i*2:], u)
	}
	if err := db2.Put([]byte("_http://tauri.localhost\x00\x01rockoon-pref"), buf, nil); err != nil {
		t.Fatalf("put2: %v", err)
	}
	_ = db2.Close()

	got2 := readChromiumLocalStoragePref(dir2)
	if got2 != want2 {
		t.Fatalf("UTF-16LE pref = %q, want %q", got2, want2)
	}

	// 3. Smoke check against real local Tauri 2.x LevelDB if present on dev machine
	if localAppData := os.Getenv("LOCALAPPDATA"); localAppData != "" {
		realDir := filepath.Join(localAppData, "com.ghomist.rockoon", "EBWebView", "Default", "Local Storage", "leveldb")
		if _, err := os.Stat(realDir); err == nil {
			realGot := readChromiumLocalStoragePref(realDir)
			if realGot != "" {
				var m map[string]any
				if err := json.Unmarshal([]byte(realGot), &m); err != nil {
					t.Fatalf("real Tauri 2.x pref invalid JSON: %v", err)
				}
				t.Logf("Successfully migrated real Tauri 2.x pref (%d keys, instancePath=%v, playtime=%v)", len(m), m["instancePath"], m["playtime"])
			}
		}
	}
}
