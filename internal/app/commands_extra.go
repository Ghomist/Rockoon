package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"rockoon/internal/assets"
	"rockoon/internal/netcfg"
	"rockoon/internal/win32"
)

// ── Resources SHA256 ────────────────────────────────────────

type ResourceFile struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"`
	Size   uint64 `json:"size"`
	Sha256 string `json:"sha256"`
}

func (a *App) HashInstanceResources(instancePath string) []ResourceFile {
	out := make([]ResourceFile, 0)
	loader := filepath.Join(instancePath, "ModLoader")
	a.scanResources(filepath.Join(loader, "Maps"), "map", []string{".nmo", ".cmo"}, true, &out)
	a.scanResources(filepath.Join(loader, "Mods"), "mod", []string{".bmod", ".bmodp", ".zip"}, false, &out)
	return out
}

func (a *App) scanResources(dir, kind string, exts []string, recursive bool, out *[]ResourceFile) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		full := filepath.Join(dir, e.Name())
		if e.IsDir() {
			if recursive {
				a.scanResources(full, kind, exts, recursive, out)
			}
			continue
		}
		if !e.Type().IsRegular() {
			continue
		}
		low := strings.ToLower(e.Name())
		low = strings.TrimSuffix(low, ".disable")
		matched := false
		for _, ext := range exts {
			if strings.HasSuffix(low, ext) {
				matched = true
				break
			}
		}
		if !matched {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		hash, err := a.cachedSha256(full, info.Size(), info.ModTime().UnixNano())
		if err != nil {
			continue
		}
		*out = append(*out, ResourceFile{
			Path:   full,
			Kind:   kind,
			Size:   uint64(info.Size()),
			Sha256: hash,
		})
	}
}

func (a *App) cachedSha256(path string, size, modUnix int64) (string, error) {
	a.hashCacheMu.Lock()
	if e, ok := a.hashCache[path]; ok && e.size == size && e.modUnix == modUnix {
		a.hashCacheMu.Unlock()
		return e.sha256, nil
	}
	a.hashCacheMu.Unlock()

	hash, err := sha256File(path)
	if err != nil {
		return "", err
	}
	a.hashCacheMu.Lock()
	a.hashCache[path] = hashCacheEntry{size: size, modUnix: modUnix, sha256: hash}
	a.hashCacheMu.Unlock()
	return hash, nil
}

// ── Vanilla Asset Verification ──────────────────────────────

type VanillaFileState struct {
	Path   string `json:"path"`
	Group  string `json:"group"`
	Reason string `json:"reason"`
}

type vanillaManifest struct {
	Files map[string]string `json:"files"`
}

var allVanillaGroups = []string{"levels", "ph", "core", "textures", "sky", "sounds"}

func vanillaGroupOf(rel string) string {
	low := strings.ToLower(rel)
	slash := strings.LastIndexByte(low, '/')
	if slash == -1 {
		return ""
	}
	dir := low[:slash]
	file := low[slash+1:]
	dot := strings.LastIndexByte(file, '.')
	if dot == -1 {
		return ""
	}
	ext := file[dot+1:]
	switch {
	case dir == "3d entities/level" && ext == "nmo":
		return "levels"
	case dir == "3d entities/ph" && ext == "nmo":
		return "ph"
	case dir == "3d entities" && ext == "nmo":
		return "core"
	case dir == "textures" && (ext == "bmp" || ext == "tga" || ext == "avi"):
		return "textures"
	case dir == "textures/sky" && ext == "bmp":
		return "sky"
	case dir == "sounds" && ext == "wav":
		return "sounds"
	default:
		return ""
	}
}

func (a *App) VerifyVanilla(instancePath string, groups []string) ([]VanillaFileState, error) {
	st, err := os.Stat(instancePath)
	if err != nil || !st.IsDir() {
		return nil, fmt.Errorf("不是有效的游戏目录：%s", instancePath)
	}
	var m vanillaManifest
	if err := json.Unmarshal(assets.VanillaManifestJSON, &m); err != nil {
		return nil, fmt.Errorf("原版清单解析失败：%v", err)
	}
	if len(groups) == 0 {
		groups = allVanillaGroups
	}

	mismatched := make([]VanillaFileState, 0)
	for rel, want := range m.Files {
		grp := vanillaGroupOf(rel)
		if grp == "" || !slices.Contains(groups, grp) {
			continue
		}
		target := instancePath
		valid := true
		for _, seg := range strings.Split(rel, "/") {
			if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, ":") {
				valid = false
				break
			}
			target = filepath.Join(target, seg)
		}
		if !valid {
			continue
		}
		got, err := sha256File(target)
		if err != nil {
			mismatched = append(mismatched, VanillaFileState{Path: rel, Group: grp, Reason: "missing"})
		} else if got != want {
			mismatched = append(mismatched, VanillaFileState{Path: rel, Group: grp, Reason: "modified"})
		}
	}
	return mismatched, nil
}

// ── Blender + BBP ───────────────────────────────────────────

type BbpModule struct {
	Module        string `json:"module"`
	Version       string `json:"version"`
	Enabled       bool   `json:"enabled"`
	TextureFolder string `json:"textureFolder"`
	Path          string `json:"path"`
}

type BlenderProbe struct {
	Version       string      `json:"version"`
	ExtensionsDir string      `json:"extensionsDir"`
	Bbp           []BbpModule `json:"bbp"`
}

type BbpRelease struct {
	Tag       string `json:"tag"`
	AssetName string `json:"assetName"`
	URL       string `json:"url"`
	Size      uint64 `json:"size"`
}

func resolveBlenderExe(p string) string {
	if strings.EqualFold(filepath.Base(p), "blender-launcher.exe") {
		return filepath.Join(filepath.Dir(p), "blender.exe")
	}
	return p
}

func writeBlenderScript(name, body string) (string, error) {
	dir := filepath.Join(os.TempDir(), "rockoon-blender")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(dir, name)
	return p, os.WriteFile(p, []byte(body), 0o644)
}

func runBlenderBackground(exe, name, body string, args ...string) (string, error) {
	script, err := writeBlenderScript(name, body)
	if err != nil {
		return "", err
	}
	cmdArgs := append([]string{"-b", "--python", script, "--"}, args...)
	cmd := exec.Command(resolveBlenderExe(exe), cmdArgs...)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	out, err := cmd.CombinedOutput()
	for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "ROCKOON_"); ok {
			return rest, nil
		}
	}
	if err != nil {
		return "", fmt.Errorf("无法启动 Blender：%v", err)
	}
	return "", fmt.Errorf("Blender 没有返回结果")
}

func (a *App) BlenderFind() []string {
	var candidates []string
	for _, d := range win32.BlenderRegistryInstallDirs() {
		candidates = append(candidates, filepath.Join(d, "blender.exe"))
	}
	for _, envVar := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if pf := os.Getenv(envVar); pf != "" {
			base := filepath.Join(pf, "Blender Foundation")
			if entries, err := os.ReadDir(base); err == nil {
				for _, e := range entries {
					candidates = append(candidates, filepath.Join(base, e.Name(), "blender.exe"))
				}
			}
			candidates = append(candidates, filepath.Join(pf, "Steam", "steamapps", "common", "Blender", "blender.exe"))
		}
	}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		if d != "" {
			candidates = append(candidates, filepath.Join(d, "blender.exe"))
		}
	}

	out := make([]string, 0)
	for _, c := range candidates {
		resolved := resolveBlenderExe(c)
		st, err := os.Stat(resolved)
		if err != nil || st.IsDir() {
			continue
		}
		dup := false
		for _, existing := range out {
			if strings.EqualFold(existing, c) {
				dup = true
				break
			}
		}
		if !dup {
			out = append(out, c)
		}
	}
	return out
}

func (a *App) BlenderProbe(exe string) (BlenderProbe, error) {
	line, err := runBlenderBackground(exe, "probe.py", assets.BlenderProbePy)
	if err != nil {
		return BlenderProbe{}, err
	}
	rawJSON, ok := strings.CutPrefix(line, "JSON:")
	if !ok {
		return BlenderProbe{}, fmt.Errorf("Blender 返回了意外的结果：%s", line)
	}
	var probe BlenderProbe
	if err := json.Unmarshal([]byte(rawJSON), &probe); err != nil {
		return BlenderProbe{}, fmt.Errorf("解析 Blender 返回失败：%v", err)
	}
	if probe.Bbp == nil {
		probe.Bbp = []BbpModule{}
	}
	return probe, nil
}

func (a *App) BlenderConfigureBbp(exe, textures string) error {
	line, err := runBlenderBackground(exe, "configure.py", assets.BlenderConfigurePy, textures)
	if err != nil {
		return err
	}
	if errMsg, ok := strings.CutPrefix(line, "ERROR:"); ok {
		return fmt.Errorf("%s", errMsg)
	}
	return nil
}

func (a *App) BlenderOpenMap(exe, mapPath, textures string) error {
	script, err := writeBlenderScript("open_map.py", assets.BlenderOpenMapPy)
	if err != nil {
		return err
	}
	cmd := exec.Command(resolveBlenderExe(exe), "--python", script, "--", mapPath, textures)
	cmd.Dir = filepath.Dir(mapPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	return cmd.Start()
}

func (a *App) BbpLatestRelease() (BbpRelease, error) {
	req, err := http.NewRequest(http.MethodGet, "https://api.github.com/repos/yyc12345/BallanceBlenderHelper/releases/latest", nil)
	if err != nil {
		return BbpRelease{}, err
	}
	req.Header.Set("User-Agent", "Rockoon")
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := netcfg.Client().Do(req)
	if err != nil {
		return BbpRelease{}, fmt.Errorf("连接 GitHub 失败：%v", err)
	}
	defer resp.Body.Close()

	var body struct {
		TagName string `json:"tag_name"`
		Assets  []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
			Size               uint64 `json:"size"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return BbpRelease{}, fmt.Errorf("解析 GitHub 返回失败：%v", err)
	}
	for _, asset := range body.Assets {
		if strings.Contains(asset.Name, "windows") && strings.HasSuffix(asset.Name, ".zip") {
			return BbpRelease{
				Tag:       body.TagName,
				AssetName: asset.Name,
				URL:       asset.BrowserDownloadURL,
				Size:      asset.Size,
			}, nil
		}
	}
	return BbpRelease{}, fmt.Errorf("BBP %s 没有 windows 版本的安装包", body.TagName)
}

// ── Network Proxy ───────────────────────────────────────────

func (a *App) SetNetworkConfig(config netcfg.NetworkConfig) {
	netcfg.Apply(config)
}

func (a *App) TestNetworkConfig(config netcfg.NetworkConfig, url string) netcfg.NetworkTestResult {
	return netcfg.Test(config, url)
}

// ── Portable Self-Update ────────────────────────────────────

const (
	portableGitHubStableURL = "https://github.com/Ghomist/Rockoon/releases/latest/download/portable.json"
	portableGitHubAPIURL    = "https://api.github.com/repos/Ghomist/Rockoon/releases?per_page=10"
)

type portableManifest struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	Sha256  string `json:"sha256"`
	Size    uint64 `json:"size"`
	Notes   string `json:"notes"`
}

type PortableUpdate struct {
	Version string `json:"version"`
	Notes   string `json:"notes"`
	Size    uint64 `json:"size"`
	Ready   bool   `json:"ready"`
}

type portableProgressPayload struct {
	Downloaded uint64 `json:"downloaded"`
	Total      uint64 `json:"total"`
	Percent    uint64 `json:"percent"`
}

func isPrereleaseVersion(v string) bool {
	return strings.Contains(strings.TrimSpace(v), "-")
}

func fetchManifestFromURL(client *http.Client, url string) (portableManifest, int, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return portableManifest{}, 0, err
	}
	req.Header.Set("User-Agent", "Rockoon/"+AppVersionString)
	resp, err := client.Do(req)
	if err != nil {
		return portableManifest{}, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return portableManifest{}, resp.StatusCode, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var m portableManifest
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		return portableManifest{}, resp.StatusCode, fmt.Errorf("单文件版更新清单格式不对：%v", err)
	}
	if strings.TrimSpace(m.Version) == "" || strings.TrimSpace(m.URL) == "" {
		return portableManifest{}, resp.StatusCode, fmt.Errorf("更新清单缺少 version 或 url")
	}
	return m, resp.StatusCode, nil
}

func fetchGitHubPrereleaseManifest(client *http.Client) (portableManifest, int, error) {
	req, err := http.NewRequest(http.MethodGet, portableGitHubAPIURL, nil)
	if err != nil {
		return portableManifest{}, 0, err
	}
	req.Header.Set("User-Agent", "Rockoon/"+AppVersionString)
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil {
		return portableManifest{}, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return portableManifest{}, resp.StatusCode, fmt.Errorf("GitHub API HTTP %d", resp.StatusCode)
	}
	var releases []struct {
		Draft  bool `json:"draft"`
		Assets []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&releases); err != nil {
		return portableManifest{}, resp.StatusCode, err
	}
	for _, rel := range releases {
		if rel.Draft {
			continue
		}
		for _, a := range rel.Assets {
			if a.Name == "portable.json" && a.BrowserDownloadURL != "" {
				return fetchManifestFromURL(client, a.BrowserDownloadURL)
			}
		}
	}
	return portableManifest{}, http.StatusNotFound, fmt.Errorf("未找到包含 portable.json 的预发布版本")
}

// fetchPortableManifest tries the user's preferred download hub mirror first,
// then falls back to GitHub so domestic users get full speed while never losing reachability.
func fetchPortableManifest(hubOrigin string) (portableManifest, bool, error) {
	client := netcfg.ClientFor(netcfg.Current(), 10*time.Second, 12*time.Second)
	client.Timeout = 15 * time.Second
	prerelease := isPrereleaseVersion(AppVersionString)

	var urls []string
	origin := strings.TrimRight(strings.TrimSpace(hubOrigin), "/")
	if origin != "" {
		u := origin + "/rockoon/updater/portable.json"
		if prerelease {
			u += "?channel=prerelease"
		}
		urls = append(urls, u)
	}

	var lastErr error
	allNotFound := true
	for _, u := range urls {
		m, status, err := fetchManifestFromURL(client, u)
		if err == nil {
			return m, false, nil
		}
		if status != http.StatusNotFound {
			allNotFound = false
		}
		lastErr = err
	}

	// Fallback to GitHub
	var (
		m      portableManifest
		status int
		err    error
	)
	if prerelease {
		m, status, err = fetchGitHubPrereleaseManifest(client)
	} else {
		m, status, err = fetchManifestFromURL(client, portableGitHubStableURL)
	}
	if err == nil {
		return m, false, nil
	}
	if status != http.StatusNotFound {
		allNotFound = false
	}
	lastErr = err
	return portableManifest{}, allNotFound, fmt.Errorf("读取更新清单失败：%v", lastErr)
}

func splitPrerelease(v string) (core string, pre string) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if idx := strings.IndexByte(v, '-'); idx != -1 {
		return v[:idx], v[idx+1:]
	}
	return v, ""
}

// compareIdentifiers compares two pre-release identifiers (e.g. "a2" vs "a10", "beta.1" vs "beta.2").
func comparePrerelease(a, b string) int {
	if a == b {
		return 0
	}
	if a == "" {
		return 1 // stable > prerelease
	}
	if b == "" {
		return -1
	}
	pa := strings.Split(a, ".")
	pb := strings.Split(b, ".")
	maxLen := len(pa)
	if len(pb) > maxLen {
		maxLen = len(pb)
	}
	for i := 0; i < maxLen; i++ {
		if i >= len(pa) {
			return -1
		}
		if i >= len(pb) {
			return 1
		}
		if pa[i] == pb[i] {
			continue
		}
		if c := compareAlphaNum(pa[i], pb[i]); c != 0 {
			return c
		}
	}
	return 0
}

func compareAlphaNum(a, b string) int {
	splitAlphaNum := func(s string) (prefix string, num uint64, hasNum bool) {
		i := 0
		for i < len(s) && (s[i] < '0' || s[i] > '9') {
			i++
		}
		if i < len(s) {
			if n, err := strconv.ParseUint(s[i:], 10, 64); err == nil {
				return s[:i], n, true
			}
		}
		return s, 0, false
	}
	pa, na, ha := splitAlphaNum(a)
	pb, nb, hb := splitAlphaNum(b)
	if pa == pb && ha && hb {
		if na < nb {
			return -1
		}
		if na > nb {
			return 1
		}
		return 0
	}
	if a < b {
		return -1
	}
	return 1
}

// isVersionNewer returns true iff SemVer `a` is strictly newer than `b` (including pre-releases).
func isVersionNewer(a, b string) bool {
	coreA, preA := splitPrerelease(a)
	coreB, preB := splitPrerelease(b)

	pa := strings.Split(coreA, ".")
	pb := strings.Split(coreB, ".")
	maxLen := len(pa)
	if len(pb) > maxLen {
		maxLen = len(pb)
	}
	for i := 0; i < maxLen; i++ {
		var an, bn uint64
		if i < len(pa) {
			an, _ = strconv.ParseUint(pa[i], 10, 64)
		}
		if i < len(pb) {
			bn, _ = strconv.ParseUint(pb[i], 10, 64)
		}
		if an != bn {
			return an > bn
		}
	}
	return comparePrerelease(preA, preB) > 0
}

func isStagedUpdateValid(path string, expectedSize uint64, expectedSha256 string) bool {
	st, err := os.Stat(path)
	if err != nil || st.IsDir() {
		return false
	}
	if expectedSize != 0 && uint64(st.Size()) != expectedSize {
		return false
	}
	got, err := sha256File(path)
	if err != nil {
		return false
	}
	return strings.EqualFold(got, strings.TrimSpace(expectedSha256))
}

func (a *App) PortableUpdateCheck(hubOrigin string) (*PortableUpdate, error) {
	m, notFound, err := fetchPortableManifest(hubOrigin)
	if err != nil {
		if notFound {
			return nil, nil
		}
		return nil, err
	}
	if !isVersionNewer(m.Version, AppVersionString) {
		return nil, nil
	}
	ready := false
	if exe, err := os.Executable(); err == nil {
		ready = isStagedUpdateValid(exe+".new", m.Size, m.Sha256)
	}
	return &PortableUpdate{
		Version: m.Version,
		Notes:   m.Notes,
		Size:    m.Size,
		Ready:   ready,
	}, nil
}

// PortableUpdateDownload downloads and verifies the new exe into `<exe>.new` without interrupting the running app.
// If `<exe>.new` is already downloaded and matches size+sha256, it returns immediately.
func (a *App) PortableUpdateDownload(version, hubOrigin string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	m, _, err := fetchPortableManifest(hubOrigin)
	if err != nil {
		return err
	}
	if m.Version != version {
		return fmt.Errorf("更新清单已经变了（%s ≠ %s），请重新检查更新", m.Version, version)
	}
	newExe := exe + ".new"
	if isStagedUpdateValid(newExe, m.Size, m.Sha256) {
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "portable-update:progress", portableProgressPayload{
				Downloaded: m.Size,
				Total:      m.Size,
				Percent:    100,
			})
		}
		return nil
	}

	partExe := exe + ".new.part"
	_ = os.Remove(partExe)
	_ = os.Remove(newExe)

	resp, err := netcfg.Client().Get(m.URL)
	if err != nil {
		return fmt.Errorf("下载新版本失败：%v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("下载新版本失败：HTTP %d", resp.StatusCode)
	}

	total := m.Size
	if cl := resp.Header.Get("Content-Length"); cl != "" {
		if n, err := strconv.ParseUint(cl, 10, 64); err == nil && n > 0 {
			total = n
		}
	}
	f, err := os.Create(partExe)
	if err != nil {
		return err
	}
	h := sha256.New()
	buf := make([]byte, 128*1024)
	var downloaded uint64
	lastEmit := time.Now()
	for {
		n, rErr := resp.Body.Read(buf)
		if n > 0 {
			if _, wErr := f.Write(buf[:n]); wErr != nil {
				f.Close()
				os.Remove(partExe)
				return wErr
			}
			h.Write(buf[:n])
			downloaded += uint64(n)
			if time.Since(lastEmit) >= 100*time.Millisecond && a.ctx != nil {
				wailsRuntime.EventsEmit(a.ctx, "portable-update:progress", portableProgressPayload{
					Downloaded: downloaded,
					Total:      total,
					Percent:    percentOf(downloaded, total),
				})
				lastEmit = time.Now()
			}
		}
		if rErr == io.EOF {
			break
		}
		if rErr != nil {
			f.Close()
			os.Remove(partExe)
			return rErr
		}
	}
	f.Close()

	if m.Size != 0 && downloaded != m.Size {
		os.Remove(partExe)
		return fmt.Errorf("下载的文件大小不对（%d ≠ %d 字节），已放弃升级", downloaded, m.Size)
	}
	gotHash := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(gotHash, strings.TrimSpace(m.Sha256)) {
		os.Remove(partExe)
		return fmt.Errorf("下载的文件校验失败（sha256 不一致），已放弃升级")
	}

	if err := os.Rename(partExe, newExe); err != nil {
		os.Remove(partExe)
		return err
	}
	if a.ctx != nil {
		wailsRuntime.EventsEmit(a.ctx, "portable-update:progress", portableProgressPayload{
			Downloaded: downloaded,
			Total:      downloaded,
			Percent:    100,
		})
	}
	return nil
}

// PortableUpdateInstall ensures the target version is downloaded and verified, swaps the exe in place,
// and relaunches immediately once the current process exits.
func (a *App) PortableUpdateInstall(version, hubOrigin string) error {
	if err := a.PortableUpdateDownload(version, hubOrigin); err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	newExe := exe + ".new"
	oldExe := exe + ".old"
	_ = os.Remove(oldExe)
	if err := os.Rename(exe, oldExe); err != nil {
		return fmt.Errorf("换不掉启动器（可能没有写权限）：%v", err)
	}
	if err := os.Rename(newExe, exe); err != nil {
		_ = os.Rename(oldExe, exe)
		return fmt.Errorf("升级失败，已回退到原来的启动器：%v", err)
	}

	// Wait for the current PID to exit (releases Wails SingleInstanceLock immediately) then launch the new exe
	pid := os.Getpid()
	escapedExe := strings.ReplaceAll(exe, "'", "''")
	psScript := fmt.Sprintf(
		"Wait-Process -Id %d -Timeout 10 -ErrorAction SilentlyContinue; Start-Process -FilePath '%s'",
		pid, escapedExe,
	)
	cmd := exec.Command("powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-Command", psScript)
	cmd.Dir = filepath.Dir(exe)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	if err := cmd.Start(); err != nil {
		// Fallback to cmd ping delay if powershell is unavailable
		fallback := exec.Command("cmd", "/c", fmt.Sprintf(`ping -n 2 127.0.0.1 >nul & start "" "%s"`, exe))
		fallback.Dir = filepath.Dir(exe)
		fallback.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
		_ = fallback.Start()
	}
	os.Exit(0)
	return nil
}

func (a *App) CleanupOldExe() {
	if exe, err := os.Executable(); err == nil {
		_ = os.Remove(exe + ".old")
		_ = os.Remove(exe + ".new.part")
	}
}

// ── Wine (Windows stub: required=false) ─────────────────────

type WineStatus struct {
	Required       bool    `json:"required"`
	Installed      bool    `json:"installed"`
	Source         *string `json:"source,omitempty"`
	Path           *string `json:"path,omitempty"`
	Version        *string `json:"version,omitempty"`
	BundledVersion *string `json:"bundledVersion,omitempty"`
	PrefixReady    bool    `json:"prefixReady"`
	Prefix         *string `json:"prefix,omitempty"`
	Rosetta        bool    `json:"rosetta"`
	CustomPath     *string `json:"customPath,omitempty"`
}

func (a *App) WineStatus() WineStatus                  { return WineStatus{} }
func (a *App) InstallWine(_ bool) (WineStatus, error)  { return WineStatus{}, fmt.Errorf("Windows 不需要 Wine") }
func (a *App) InstallRosetta() error                   { return fmt.Errorf("Windows 不需要 Rosetta") }
func (a *App) PrepareWinePrefix() WineStatus           { return WineStatus{} }
func (a *App) ResetWinePrefix() WineStatus             { return WineStatus{} }
func (a *App) SetCustomWine(_ *string) WineStatus      { return WineStatus{} }
func (a *App) OpenWineConfig() error                   { return fmt.Errorf("Windows 不需要 Wine") }

// ── Process ─────────────────────────────────────────────────

func (a *App) Execute(cwd, bin string, env map[string]string, args []string, highPriority bool) (uint32, error) {
	return win32.Execute(cwd, bin, env, args, highPriority)
}

func (a *App) Kill(pid uint32) error {
	return win32.KillProcess(pid)
}

func (a *App) Check(pid uint32) bool {
	return win32.IsAlivePlayer(pid)
}

func (a *App) FindProcesses(image string) []uint32 {
	return win32.FindProcesses(image)
}
