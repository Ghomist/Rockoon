package app

import (
	"archive/zip"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"rockoon/internal/assets"
)

func TestVanillaManifestCountsAndVerify(t *testing.T) {
	var m vanillaManifest
	if err := json.Unmarshal(assets.VanillaManifestJSON, &m); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	counts := map[string]int{}
	for rel := range m.Files {
		if g := vanillaGroupOf(rel); g != "" {
			counts[g]++
		}
	}
	want := map[string]int{
		"levels":   13,
		"ph":       26,
		"core":     12,
		"textures": 81,
		"sky":      60,
		"sounds":   62,
	}
	for k, n := range want {
		if counts[k] != n {
			t.Fatalf("vanilla group %s count = %d, want %d", k, counts[k], n)
		}
	}

	root := t.TempDir()
	lvlDir := filepath.Join(root, "3D Entities", "Level")
	_ = os.MkdirAll(lvlDir, 0o755)
	_ = os.WriteFile(filepath.Join(lvlDir, "Level_01.NMO"), []byte("modified"), 0o644)

	a := NewApp(nil)
	res, err := a.VerifyVanilla(root, []string{"levels"})
	if err != nil {
		t.Fatalf("VerifyVanilla: %v", err)
	}
	if len(res) != 13 {
		t.Fatalf("expected 13 mismatches, got %d", len(res))
	}
	foundMod, foundMiss := false, false
	for _, s := range res {
		if s.Path == "3D Entities/Level/Level_01.NMO" && s.Reason == "modified" {
			foundMod = true
		}
		if s.Path == "3D Entities/Level/Level_02.NMO" && s.Reason == "missing" {
			foundMiss = true
		}
	}
	if !foundMod || !foundMiss {
		t.Fatalf("expected both modified and missing: mod=%v miss=%v", foundMod, foundMiss)
	}
}

func TestHashInstanceResources(t *testing.T) {
	root := t.TempDir()
	maps := filepath.Join(root, "ModLoader", "Maps", "sub")
	mods := filepath.Join(root, "ModLoader", "Mods", "nested")
	_ = os.MkdirAll(maps, 0o755)
	_ = os.MkdirAll(mods, 0o755)

	_ = os.WriteFile(filepath.Join(maps, "A.NMO"), []byte("abc"), 0o644)
	_ = os.WriteFile(filepath.Join(maps, "b.cmo.disable"), []byte("abc"), 0o644)
	_ = os.WriteFile(filepath.Join(maps, "readme.txt"), []byte("abc"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "ModLoader", "Mods", "M.bmodp"), []byte("abc"), 0o644)
	_ = os.WriteFile(filepath.Join(mods, "deep.bmod"), []byte("abc"), 0o644)

	a := NewApp(nil)
	found := a.HashInstanceResources(root)
	if len(found) != 3 {
		t.Fatalf("expected 3 resources, got %d: %+v", len(found), found)
	}
	const shaAbc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
	for _, rf := range found {
		if rf.Sha256 != shaAbc {
			t.Fatalf("unexpected sha256 for %s: %s", rf.Path, rf.Sha256)
		}
	}
}

func TestZipExtractStripCancelAndZipSlip(t *testing.T) {
	dir := t.TempDir()
	makeZip := func(name string, entries map[string][]byte) string {
		p := filepath.Join(dir, name)
		f, _ := os.Create(p)
		zw := zip.NewWriter(f)
		for k, v := range entries {
			w, _ := zw.Create(k)
			_, _ = w.Write(v)
		}
		zw.Close()
		f.Close()
		return p
	}

	// Strip top level + backslashes
	z1 := makeZip("player.zip", map[string][]byte{
		`BallancePlayer-0.3.9\Player.exe`: []byte("MZ"),
	})
	out1 := filepath.Join(dir, "out1")
	_ = os.MkdirAll(out1, 0o755)
	if cancelled, err := extractZipWith(z1, out1, true, nil, func(uint64, uint64) {}); err != nil || cancelled {
		t.Fatalf("extractZipWith strip: err=%v cancelled=%v", err, cancelled)
	}
	if _, err := os.Stat(filepath.Join(out1, "Player.exe")); err != nil {
		t.Fatalf("expected Player.exe after strip: %v", err)
	}

	// Cancel cleans up
	out2 := filepath.Join(dir, "out2")
	_ = os.MkdirAll(out2, 0o755)
	cancel := &atomic.Bool{}
	cancel.Store(true)
	if cancelled, err := extractZipWith(z1, out2, true, cancel, func(uint64, uint64) {}); err != nil || !cancelled {
		t.Fatalf("expected cancel: err=%v cancelled=%v", err, cancelled)
	}
	entries, _ := os.ReadDir(out2)
	if len(entries) != 0 {
		t.Fatalf("expected empty dir after cancel, got %d", len(entries))
	}

	// Zip-slip rejected
	zBad := makeZip("evil.zip", map[string][]byte{"../evil.txt": []byte("boom")})
	out3 := filepath.Join(dir, "out3")
	_ = os.MkdirAll(out3, 0o755)
	if _, err := extractZipWith(zBad, out3, false, nil, func(uint64, uint64) {}); err == nil {
		t.Fatalf("expected zip-slip error")
	}
}

func TestHelpersAndFsOps(t *testing.T) {
	// SemVer + prerelease comparisons
	cases := []struct {
		a, b string
		want bool
	}{
		{"2.10.0", "2.9.0", true},
		{"2.9.0", "2.9.0", false},
		{"2.9", "2.9.1", false},
		{"3.0.0-a1", "2.9.0", true},
		{"3.0.0-a2", "3.0.0-a1", true},
		{"3.0.0-a10", "3.0.0-a2", true},
		{"3.0.0-a1", "3.0.0-a1", false},
		{"3.0.0", "3.0.0-a1", true},
		{"3.0.0-a1", "3.0.0", false},
		{"3.0.0-beta.1", "3.0.0-a9", true},
	}
	for _, tc := range cases {
		if got := isVersionNewer(tc.a, tc.b); got != tc.want {
			t.Fatalf("isVersionNewer(%q, %q) = %v, want %v", tc.a, tc.b, got, tc.want)
		}
	}
	if s, tot, ok := parseContentRange("bytes 500-999/1000"); !ok || s != 500 || tot != 1000 {
		t.Fatalf("parseContentRange failed: %d %d %v", s, tot, ok)
	}

	a := NewApp(nil)
	dir := t.TempDir()
	modTarget := filepath.Join(dir, "ModLoader", "Mods", "RockoonIO.bmodp")
	if len(assets.BuiltinMod()) > 0 {
		if err := a.InstallRockoonMod(modTarget); err != nil {
			t.Fatalf("InstallRockoonMod: %v", err)
		}
		if !a.Exists(modTarget) {
			t.Fatalf("RockoonIO.bmodp not installed")
		}
	} else {
		if err := os.MkdirAll(filepath.Dir(modTarget), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(modTarget, []byte("stub"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.Disable(filepath.Dir(modTarget), "RockoonIO.bmodp"); err != nil {
		t.Fatalf("Disable: %v", err)
	}
	if !a.Exists(modTarget + ".disable") {
		t.Fatalf("expected disabled file")
	}
	if err := a.Enable(filepath.Dir(modTarget), "RockoonIO.bmodp.disable"); err != nil {
		t.Fatalf("Enable: %v", err)
	}
	if !a.Exists(modTarget) {
		t.Fatalf("expected re-enabled file")
	}
}

func TestToWindowsPath(t *testing.T) {
	if got := ToWindowsPath("/Users/me/Ballance/Maps/My Map.nmo"); got != `Z:\Users\me\Ballance\Maps\My Map.nmo` {
		t.Fatalf("ToWindowsPath = %q", got)
	}
	if got := ToWindowsPath("1"); got != "1" {
		t.Fatalf("ToWindowsPath(1) = %q", got)
	}
	if got := ToWindowsPath(`C:\already\windows`); got != `C:\already\windows` {
		t.Fatalf("ToWindowsPath(win) = %q", got)
	}
}

func TestAssetHandlerServesBmpWithCacheBuster(t *testing.T) {
	a := NewApp(nil)
	dir := t.TempDir()
	bmpPath := filepath.Join(dir, "TestTex.bmp")
	if err := os.WriteFile(bmpPath, []byte("BMfakebmpdata"), 0o644); err != nil {
		t.Fatal(err)
	}
	handler := a.AssetHandler()
	for _, rawURL := range []string{
		"/__local_file?path=" + url.QueryEscape(bmpPath) + "&t=12345",
		"/__local_file?path=" + url.QueryEscape(bmpPath) + "?t=12345",
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", rawURL, nil)
		handler.ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("GET %s -> status %d, want 200", rawURL, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "image/bmp" {
			t.Fatalf("GET %s -> Content-Type %q, want image/bmp", rawURL, ct)
		}
	}
}

func TestCopySameFileAndDirectoryGuard(t *testing.T) {
	a := NewApp(nil)
	dir := t.TempDir()
	p := filepath.Join(dir, "sample.nmo")
	want := []byte("Nemo Fi sample payload")
	if err := os.WriteFile(p, want, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := a.Copy(p, p); err != nil {
		t.Fatalf("Copy same file failed: %v", err)
	}
	got, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("Copy same file corrupted content: got %q, want %q", got, want)
	}
	if err := a.Copy(dir, filepath.Join(dir, "out.nmo")); err == nil {
		t.Fatalf("expected error when copying directory")
	}
}
