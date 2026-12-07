package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func TestGameLogsDiscoveryReadDecodeAndClear(t *testing.T) {
	a := NewApp(nil)
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "ModLoader", "Logs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "Bin"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Primary BML log (UTF-8 with BOM + CRLF)
	bmlPath := filepath.Join(root, "ModLoader", "ModLoader.log")
	bmlBody := "\xef\xbb\xbf[INFO] BML+ initialized\r\n[ERROR] Failed to load mod\r\n"
	if err := os.WriteFile(bmlPath, []byte(bmlBody), 0o644); err != nil {
		t.Fatal(err)
	}

	// Primary Player log (GBK-encoded Chinese text)
	playerPath := filepath.Join(root, "Bin", "Player.log")
	gbkBytes, err := simplifiedchinese.GB18030.NewEncoder().Bytes([]byte("[INFO] 加载地图：测试关卡.nmo\r\n[WARN] 分辨率回退\r\n"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(playerPath, gbkBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	// Extra log in ModLoader/Logs
	extraPath := filepath.Join(root, "ModLoader", "Logs", "crash.log")
	if err := os.WriteFile(extraPath, []byte("stack trace\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	sources := a.ListGameLogs(root)
	if len(sources) < 3 {
		t.Fatalf("expected at least 3 log sources, got %d: %+v", len(sources), sources)
	}
	if sources[0].ID != "bml" || !sources[0].Exists || sources[1].ID != "player" || !sources[1].Exists {
		t.Fatalf("unexpected primary sources: %+v", sources[:2])
	}

	// Read UTF-8 BOM log
	res, err := a.ReadGameLog(bmlPath, 0)
	if err != nil {
		t.Fatalf("ReadGameLog(bml): %v", err)
	}
	if !res.Exists || res.Truncated || !strings.HasPrefix(res.Content, "[INFO] BML+ initialized\n") {
		t.Fatalf("unexpected bml content: %+v", res)
	}

	// Read GBK log
	pRes, err := a.ReadGameLog(playerPath, 0)
	if err != nil {
		t.Fatalf("ReadGameLog(player): %v", err)
	}
	if !strings.Contains(pRes.Content, "加载地图：测试关卡.nmo") || !strings.Contains(pRes.Content, "分辨率回退") {
		t.Fatalf("GBK decode failed: %q", pRes.Content)
	}

	// Tail truncation skips leading partial line
	bigPath := filepath.Join(root, "Bin", "big.log")
	var sb strings.Builder
	for i := 0; i < 200; i++ {
		sb.WriteString("LINE-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ\n")
	}
	if err := os.WriteFile(bigPath, []byte(sb.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	tRes, err := a.ReadGameLog(bigPath, 200)
	if err != nil {
		t.Fatalf("ReadGameLog(truncated): %v", err)
	}
	if !tRes.Truncated || !strings.HasPrefix(tRes.Content, "LINE-0123456789") {
		t.Fatalf("expected clean truncated line boundary, got truncated=%v content=%q", tRes.Truncated, tRes.Content)
	}

	// Non-existent .log returns Exists=false without error
	missRes, err := a.ReadGameLog(filepath.Join(root, "Bin", "missing.log"), 0)
	if err != nil || missRes.Exists {
		t.Fatalf("expected missing log Exists=false, got err=%v res=%+v", err, missRes)
	}

	// Safety: reject non-.log files
	if _, err := a.ReadGameLog(filepath.Join(root, "Database.tdb"), 0); err == nil {
		t.Fatalf("expected error reading non-.log file")
	}
	if err := a.ClearGameLog(filepath.Join(root, "Database.tdb")); err == nil {
		t.Fatalf("expected error clearing non-.log file")
	}

	// Clear existing log
	if err := a.ClearGameLog(bmlPath); err != nil {
		t.Fatalf("ClearGameLog: %v", err)
	}
	cleared, err := a.ReadGameLog(bmlPath, 0)
	if err != nil || cleared.TotalSize != 0 || cleared.Content != "" {
		t.Fatalf("expected empty cleared log, got err=%v res=%+v", err, cleared)
	}
}
