package app

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"
)

const (
	defaultLogReadBytes = 512 * 1024
	maxLogReadBytes     = 8 * 1024 * 1024
)

type GameLogSource struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"` // "bml" | "player" | "wine" | "other"
	Path     string `json:"path"`
	RelPath  string `json:"relPath"`
	Exists   bool   `json:"exists"`
	Size     int64  `json:"size"`
	ModTime  int64  `json:"modTime"`
}

type GameLogContent struct {
	Path      string `json:"path"`
	Exists    bool   `json:"exists"`
	Content   string `json:"content"`
	TotalSize int64  `json:"totalSize"`
	ModTime   int64  `json:"modTime"`
	Truncated bool   `json:"truncated"`
}

func buildLogSource(id, name, category, fullPath, relPath string) GameLogSource {
	src := GameLogSource{
		ID:       id,
		Name:     name,
		Category: category,
		Path:     fullPath,
		RelPath:  relPath,
	}
	if st, err := os.Stat(fullPath); err == nil && !st.IsDir() {
		src.Exists = true
		src.Size = st.Size()
		src.ModTime = st.ModTime().UnixMilli()
	}
	return src
}

func inferLogCategory(name string, fallback string) string {
	low := strings.ToLower(name)
	switch {
	case strings.Contains(low, "modloader") || strings.Contains(low, "bml"):
		return "bml"
	case strings.Contains(low, "player"):
		return "player"
	default:
		return fallback
	}
}

// ListGameLogs discovers BML/BML+, Player, and platform (macOS Wine) log files for an instance.
func (a *App) ListGameLogs(instancePath string) []GameLogSource {
	out := make([]GameLogSource, 0, 6)
	seen := make(map[string]struct{})
	add := func(src GameLogSource) {
		key := strings.ToLower(filepath.Clean(src.Path))
		if _, dup := seen[key]; dup {
			return
		}
		seen[key] = struct{}{}
		out = append(out, src)
	}

	if strings.TrimSpace(instancePath) != "" {
		// Always show the two canonical slots first so users know where they live even before first run.
		add(buildLogSource(
			"bml",
			"ModLoader.log",
			"bml",
			filepath.Join(instancePath, "ModLoader", "ModLoader.log"),
			"ModLoader/ModLoader.log",
		))
		add(buildLogSource(
			"player",
			"Player.log",
			"player",
			filepath.Join(instancePath, "Bin", "Player.log"),
			"Bin/Player.log",
		))

		scanDir := func(relDir, defaultCat string) {
			dir := instancePath
			if relDir != "" {
				dir = filepath.Join(instancePath, filepath.FromSlash(relDir))
			}
			entries, err := os.ReadDir(dir)
			if err != nil {
				return
			}
			var extras []GameLogSource
			for _, e := range entries {
				if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".log") {
					continue
				}
				full := filepath.Join(dir, e.Name())
				rel := e.Name()
				if relDir != "" {
					rel = relDir + "/" + e.Name()
				}
				cat := inferLogCategory(e.Name(), defaultCat)
				extras = append(extras, buildLogSource("extra:"+rel, e.Name(), cat, full, rel))
			}
			sort.Slice(extras, func(i, j int) bool {
				if extras[i].ModTime != extras[j].ModTime {
					return extras[i].ModTime > extras[j].ModTime
				}
				return strings.ToLower(extras[i].Name) < strings.ToLower(extras[j].Name)
			})
			for _, src := range extras {
				add(src)
			}
		}

		scanDir("ModLoader", "bml")
		scanDir("ModLoader/Logs", "bml")
		scanDir("Bin", "player")
		scanDir("", "other")
	}

	for _, extra := range platformExtraLogs() {
		add(extra)
	}
	return out
}

func decodeLogBytes(raw []byte) string {
	// Strip UTF-8 BOM if present
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	var text string
	if utf8.Valid(raw) {
		text = string(raw)
	} else {
		// Windows Ballance Player / BML may write GBK/CP936 paths or messages
		decoded, err := io.ReadAll(transform.NewReader(bytes.NewReader(raw), simplifiedchinese.GB18030.NewDecoder()))
		if err == nil && utf8.Valid(decoded) {
			text = string(decoded)
		} else {
			text = strings.ToValidUTF8(string(raw), "\uFFFD")
		}
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	return text
}

// ReadGameLog reads up to maxBytes from the tail of a .log file, decoding UTF-8 or GB18030 cleanly.
func (a *App) ReadGameLog(path string, maxBytes int64) (GameLogContent, error) {
	clean := filepath.Clean(path)
	if !strings.HasSuffix(strings.ToLower(clean), ".log") {
		return GameLogContent{}, fmt.Errorf("只能读取 .log 日志文件")
	}
	st, err := os.Stat(clean)
	if err != nil {
		if os.IsNotExist(err) {
			return GameLogContent{Path: clean, Exists: false}, nil
		}
		return GameLogContent{}, err
	}
	if st.IsDir() {
		return GameLogContent{}, fmt.Errorf("目标路径是目录而不是日志文件")
	}

	if maxBytes <= 0 {
		maxBytes = defaultLogReadBytes
	}
	if maxBytes > maxLogReadBytes {
		maxBytes = maxLogReadBytes
	}

	f, err := os.Open(clean)
	if err != nil {
		return GameLogContent{}, err
	}
	defer f.Close()

	total := st.Size()
	truncated := false
	if total > maxBytes {
		truncated = true
		if _, err := f.Seek(total-maxBytes, io.SeekStart); err != nil {
			return GameLogContent{}, err
		}
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes))
	if err != nil {
		return GameLogContent{}, err
	}

	// When reading from mid-file, drop the leading partial line so we never start mid-character.
	if truncated {
		if nl := bytes.IndexByte(raw, '\n'); nl >= 0 && nl+1 < len(raw) {
			raw = raw[nl+1:]
		}
	}

	return GameLogContent{
		Path:      clean,
		Exists:    true,
		Content:   decodeLogBytes(raw),
		TotalSize: total,
		ModTime:   st.ModTime().UnixMilli(),
		Truncated: truncated,
	}, nil
}

// ClearGameLog truncates an existing .log file to zero bytes.
func (a *App) ClearGameLog(path string) error {
	clean := filepath.Clean(path)
	if !strings.HasSuffix(strings.ToLower(clean), ".log") {
		return fmt.Errorf("只能清空 .log 日志文件")
	}
	st, err := os.Stat(clean)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if st.IsDir() {
		return fmt.Errorf("目标路径是目录")
	}
	return os.Truncate(clean, 0)
}
