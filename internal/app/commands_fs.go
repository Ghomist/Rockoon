package app

import (
	"archive/zip"
	"encoding/base64"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	_ "golang.org/x/image/bmp"

	"rockoon/internal/assets"
	"rockoon/internal/tga"
)

type ManagedFile struct {
	Name string `json:"name"`
	Size uint64 `json:"size"`
}

type SkyboxFile struct {
	Path      string `json:"path"`
	Direction string `json:"direction"`
}

type SkyboxAnalysisResult struct {
	Files      []SkyboxFile `json:"files"`
	Directions []string     `json:"directions"`
}

func (a *App) OpenInExplorer(path string) error {
	return platformOpenInExplorer(path)
}

func (a *App) OpenPath(path string) error {
	return platformOpenPath(path)
}

func (a *App) Exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func (a *App) IsDirEmpty(path string) (bool, error) {
	_, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return true, nil
		}
		return false, err
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return false, err
	}
	return len(entries) == 0, nil
}

func (a *App) Size(path string) (uint64, error) {
	st, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	return uint64(st.Size()), nil
}

func (a *App) List(path string, exts []string) ([]ManagedFile, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	matchExts := make([]string, 0, len(exts)*2)
	for _, e := range exts {
		low := strings.ToLower(e)
		matchExts = append(matchExts, low+".disable", low)
	}

	out := make([]ManagedFile, 0)
	for _, entry := range entries {
		if entry.IsDir() || !entry.Type().IsRegular() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		matched := false
		for _, ext := range matchExts {
			if strings.HasSuffix(lower, ext) {
				matched = true
				break
			}
		}
		if !matched {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		out = append(out, ManagedFile{
			Name: name,
			Size: uint64(info.Size()),
		})
	}
	return out, nil
}

func (a *App) ListDirs(path string) ([]string, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0)
	for _, entry := range entries {
		if entry.IsDir() {
			out = append(out, filepath.Join(path, entry.Name()))
		}
	}
	return out, nil
}

func (a *App) Copy(from, to string) error {
	srcInfo, err := os.Stat(from)
	if err != nil {
		return err
	}
	if srcInfo.IsDir() {
		return fmt.Errorf("cannot copy directory as file: %s", from)
	}
	if dstInfo, err := os.Stat(to); err == nil && os.SameFile(srcInfo, dstInfo) {
		return nil
	}
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	dst, err := os.Create(to)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(dst, src)
	closeErr := dst.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func (a *App) Rename(from, to string) error {
	return os.Rename(from, to)
}

func (a *App) Mkdir(path string) error {
	return os.MkdirAll(path, 0o755)
}

func (a *App) Delete(path string) error {
	return os.Remove(path)
}

func (a *App) RemoveDir(path string) error {
	return os.RemoveAll(path)
}

func (a *App) Disable(path, fileName string) error {
	if strings.HasSuffix(fileName, ".disable") {
		return nil
	}
	absDir, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	return os.Rename(filepath.Join(absDir, fileName), filepath.Join(absDir, fileName+".disable"))
}

func (a *App) Enable(path, fileName string) error {
	if !strings.HasSuffix(fileName, ".disable") {
		return nil
	}
	absDir, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	newName := strings.ReplaceAll(fileName, ".disable", "")
	return os.Rename(filepath.Join(absDir, fileName), filepath.Join(absDir, newName))
}

func (a *App) Unzip(zipPath, outputDir string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()

	cleanOut := filepath.Clean(outputDir)
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		raw := strings.ReplaceAll(f.Name, `\`, "/")
		if strings.HasPrefix(raw, "/") || strings.Contains(raw, "..") || strings.Contains(raw, ":") {
			return fmt.Errorf("Invalid file path in archive: %s", f.Name)
		}
		dest := filepath.Clean(filepath.Join(cleanOut, filepath.FromSlash(raw)))
		if !strings.HasPrefix(strings.ToLower(dest), strings.ToLower(cleanOut)+string(os.PathSeparator)) {
			return fmt.Errorf("Invalid file path in archive: %s", f.Name)
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(dest)
		if err != nil {
			rc.Close()
			return err
		}
		_, copyErr := io.Copy(out, rc)
		rc.Close()
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

func (a *App) GetCommonDirs() []string {
	return platformCommonDirs()
}

func (a *App) GetTempDir() string {
	return os.TempDir()
}

func (a *App) InstallRockoonMod(path string) error {
	modBytes := assets.BuiltinMod()
	if len(modBytes) == 0 {
		return fmt.Errorf("这个构建里没有嵌入内置模组 RockoonIO.bmodp（构建前请先运行 pnpm build:bmodp）")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, modBytes, 0o644)
}

func (a *App) WriteFile(path string, base64Data string) error {
	data, err := base64.StdEncoding.DecodeString(base64Data)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

func (a *App) ReadFile(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

func (a *App) ReadTextFile(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// writeFileAtomic writes data to a sibling temp file, fsyncs it, and renames it
// into place so a crash or power loss cannot leave a half-written config file.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".rockoon-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func (a *App) WriteTextFile(path, content string) error {
	return writeFileAtomic(path, []byte(content), 0o644)
}

var skyboxPatterns = []struct {
	dir string
	re  *regexp.Regexp
}{
	{"Front", regexp.MustCompile(`(?i).*Front.*\.bmp$`)},
	{"Back", regexp.MustCompile(`(?i).*Back.*\.bmp$`)},
	{"Left", regexp.MustCompile(`(?i).*Left.*\.bmp$`)},
	{"Right", regexp.MustCompile(`(?i).*Right.*\.bmp$`)},
	{"Down", regexp.MustCompile(`(?i).*Down.*\.bmp$`)},
	{"Up", regexp.MustCompile(`(?i)(?:^|[^a-z])Up(?:[^a-z].*)?\.bmp$`)},
}

func (a *App) AnalyzeSkyboxFiles(dirPath string) (SkyboxAnalysisResult, error) {
	res := SkyboxAnalysisResult{
		Files:      make([]SkyboxFile, 0),
		Directions: make([]string, 0),
	}
	dirSet := make(map[string]struct{})
	err := filepath.WalkDir(dirPath, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if !strings.EqualFold(filepath.Ext(name), ".bmp") {
			return nil
		}
		for _, pat := range skyboxPatterns {
			if pat.re.MatchString(name) {
				res.Files = append(res.Files, SkyboxFile{Path: p, Direction: pat.dir})
				if _, seen := dirSet[pat.dir]; !seen {
					dirSet[pat.dir] = struct{}{}
					res.Directions = append(res.Directions, pat.dir)
				}
				break
			}
		}
		return nil
	})
	return res, err
}

func (a *App) ConvertTexture(path string) (string, error) {
	meta, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	cacheDir := filepath.Join(os.TempDir(), "rockoon-textures")
	h := fnv.New64a()
	fmt.Fprintf(h, "%s|%d|%d", path, meta.Size(), meta.ModTime().Unix())
	target := filepath.Join(cacheDir, fmt.Sprintf("%016x.png", h.Sum64()))

	if _, err := os.Stat(target); err == nil {
		return target, nil
	}
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		return "", err
	}

	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()

	var img image.Image
	if strings.EqualFold(filepath.Ext(path), ".tga") {
		img, err = tga.Decode(f)
	} else {
		img, _, err = image.Decode(f)
	}
	if err != nil {
		return "", err
	}

	out, err := os.Create(target)
	if err != nil {
		return "", err
	}
	encErr := png.Encode(out, img)
	closeErr := out.Close()
	if encErr != nil {
		return "", encErr
	}
	if closeErr != nil {
		return "", closeErr
	}
	return target, nil
}
