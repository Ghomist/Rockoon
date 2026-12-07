//go:build !windows

package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWineRootDiscoveryAndNormalize(t *testing.T) {
	dir := t.TempDir()
	packed := filepath.Join(dir, "staging", "wine")
	if err := os.MkdirAll(filepath.Join(packed, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(packed, "bin", "wine"), []byte{}, 0o755); err != nil {
		t.Fatal(err)
	}
	found, ok := findWineRoot(filepath.Join(dir, "staging"), 2)
	if !ok || found != packed {
		t.Fatalf("findWineRoot = (%q, %v), want (%q, true)", found, ok, packed)
	}

	root := filepath.Join(dir, "Wine Devel.app", "Contents", "Resources", "wine")
	if err := os.MkdirAll(filepath.Join(root, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "bin", "wine"), []byte{}, 0o755); err != nil {
		t.Fatal(err)
	}
	if got, ok := normalizeWineRoot(filepath.Join(dir, "Wine Devel.app")); !ok || got != root {
		t.Fatalf("normalizeWineRoot(.app) = (%q, %v), want (%q, true)", got, ok, root)
	}
	if got, ok := normalizeWineRoot(filepath.Join(root, "bin", "wine")); !ok || got != root {
		t.Fatalf("normalizeWineRoot(bin/wine) = (%q, %v), want (%q, true)", got, ok, root)
	}
	if _, ok := normalizeWineRoot(dir); ok {
		t.Fatalf("normalizeWineRoot(empty dir) unexpectedly succeeded")
	}
}

func TestUnixRunsImage(t *testing.T) {
	cases := []struct {
		cmd  string
		want bool
	}{
		{`Z:\Users\me\Games\Ballance\Bin\Player.exe `, true},
		{`Z:\Users\me\My Games\Bin\PLAYER.EXE -w 1024`, true},
		{`/opt/wine/bin/wine /Users/me/Bin/Player.exe`, true},
		{`C:\windows\system32\winedevice.exe`, false},
		{`Z:\Bin\NewPlayer.exe`, false},
		{`Z:\Bin\Player.exe.bak`, false},
	}
	for _, tc := range cases {
		if got := unixRunsImage(tc.cmd, "Player.exe"); got != tc.want {
			t.Errorf("unixRunsImage(%q, Player.exe) = %v, want %v", tc.cmd, got, tc.want)
		}
	}
}
