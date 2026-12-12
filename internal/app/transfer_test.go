package app

import (
	"archive/zip"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A cancelled extraction must leave files it would have overwritten intact.
func TestExtractCancelKeepsExistingFiles(t *testing.T) {
	dir := t.TempDir()
	zp := filepath.Join(dir, "p.zip")
	f, _ := os.Create(zp)
	zw := zip.NewWriter(f)
	w, _ := zw.Create("Bin/Player.exe")
	_, _ = w.Write([]byte(strings.Repeat("x", 1<<20)))
	zw.Close()
	f.Close()

	target := filepath.Join(dir, "game")
	_ = os.MkdirAll(filepath.Join(target, "Bin"), 0o755)
	exe := filepath.Join(target, "Bin", "Player.exe")
	_ = os.WriteFile(exe, []byte("old"), 0o644)

	cancel := &atomic.Bool{}
	calls := 0
	cancelled, err := extractZipWith(zp, target, false, cancel, func(done, _ uint64) {
		calls++
		if done > 0 {
			cancel.Store(true)
		}
	})
	if err != nil || !cancelled {
		t.Fatalf("cancelled=%v err=%v", cancelled, err)
	}
	if b, _ := os.ReadFile(exe); string(b) != "old" {
		t.Fatalf("existing file damaged: %d bytes", len(b))
	}
	entries, _ := os.ReadDir(filepath.Join(target, "Bin"))
	if len(entries) != 1 {
		t.Fatalf("staging leftovers: %d", len(entries))
	}
}

func TestDownloadRejectsErrorPages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "not found", http.StatusNotFound)
	}))
	defer srv.Close()
	a := &App{}
	_, _, err := a.downloadResumable("t", srv.URL, filepath.Join(t.TempDir(), "x"), &atomic.Bool{})
	if err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("want 404 error, got %v", err)
	}
}

// Cancel must interrupt a server that stopped sending data.
func TestDownloadCancelInterruptsStalledRead(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		_, _ = w.Write([]byte("partial"))
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)

	cancel := &atomic.Bool{}
	go func() {
		time.Sleep(300 * time.Millisecond)
		cancel.Store(true)
	}()
	start := time.Now()
	a := &App{}
	_, _, err := a.downloadResumable("t", srv.URL, filepath.Join(t.TempDir(), "x"), cancel)
	if err == nil || !strings.Contains(err.Error(), "取消") {
		t.Fatalf("want cancel error, got %v", err)
	}
	if time.Since(start) > 3*time.Second {
		t.Fatalf("cancel took %v", time.Since(start))
	}
}
