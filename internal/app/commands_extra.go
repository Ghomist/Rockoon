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

const portableManifestURL = "https://github.com/Ghomist/Rockoon/releases/latest/download/portable.json"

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
}

type portableProgressPayload struct {
	Downloaded uint64 `json:"downloaded"`
	Total      uint64 `json:"total"`
	Percent    uint64 `json:"percent"`
}

func fetchPortableManifest() (portableManifest, error) {
	client := netcfg.ClientFor(netcfg.Current(), 15*time.Second, 15*time.Second)
	client.Timeout = 15 * time.Second
	resp, err := client.Get(portableManifestURL)
	if err != nil {
		return portableManifest{}, fmt.Errorf("读取单文件版更新清单失败：%v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return portableManifest{}, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var m portableManifest
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		return portableManifest{}, fmt.Errorf("单文件版更新清单格式不对：%v", err)
	}
	return m, nil
}

func isVersionNewer(a, b string) bool {
	pa := strings.Split(strings.TrimPrefix(strings.TrimSpace(a), "v"), ".")
	pb := strings.Split(strings.TrimPrefix(strings.TrimSpace(b), "v"), ".")
	maxLen := len(pa)
	if len(pb) > maxLen {
		maxLen = len(pb)
	}
	for i := 0; i < maxLen; i++ {
		if i >= len(pa) {
			return false
		}
		if i >= len(pb) {
			n, _ := strconv.ParseUint(pa[i], 10, 64)
			return n > 0
		}
		an, errA := strconv.ParseUint(pa[i], 10, 64)
		bn, errB := strconv.ParseUint(pb[i], 10, 64)
		if errA == nil && errB == nil {
			if an != bn {
				return an > bn
			}
			continue
		}
		if pa[i] != pb[i] {
			return pa[i] > pb[i]
		}
	}
	return false
}

func (a *App) PortableUpdateCheck() *PortableUpdate {
	m, err := fetchPortableManifest()
	if err != nil {
		return nil
	}
	if !isVersionNewer(m.Version, AppVersionString) {
		return nil
	}
	return &PortableUpdate{
		Version: m.Version,
		Notes:   m.Notes,
		Size:    m.Size,
	}
}

func (a *App) PortableUpdateInstall(version string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	m, err := fetchPortableManifest()
	if err != nil {
		return err
	}
	if m.Version != version {
		return fmt.Errorf("更新清单已经变了（%s ≠ %s），请重新检查更新", m.Version, version)
	}
	newExe := exe + ".new"
	_ = os.Remove(newExe)

	resp, err := netcfg.Client().Get(m.URL)
	if err != nil {
		return fmt.Errorf("下载新版本失败：%v", err)
	}
	defer resp.Body.Close()

	total := m.Size
	if cl := resp.Header.Get("Content-Length"); cl != "" {
		if n, err := strconv.ParseUint(cl, 10, 64); err == nil && n > 0 {
			total = n
		}
	}
	f, err := os.Create(newExe)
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
				os.Remove(newExe)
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
			os.Remove(newExe)
			return rErr
		}
	}
	f.Close()

	if m.Size != 0 && downloaded != m.Size {
		os.Remove(newExe)
		return fmt.Errorf("下载的文件大小不对（%d ≠ %d 字节），已放弃升级", downloaded, m.Size)
	}
	gotHash := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(gotHash, strings.TrimSpace(m.Sha256)) {
		os.Remove(newExe)
		return fmt.Errorf("下载的文件校验失败（sha256 不一致），已放弃升级")
	}

	oldExe := exe + ".old"
	_ = os.Remove(oldExe)
	if err := os.Rename(exe, oldExe); err != nil {
		return fmt.Errorf("换不掉启动器：%v", err)
	}
	if err := os.Rename(newExe, exe); err != nil {
		_ = os.Rename(oldExe, exe)
		return fmt.Errorf("升级失败，已回退到原来的启动器：%v", err)
	}

	cmd := exec.Command("cmd", "/c", fmt.Sprintf(`ping -n 4 127.0.0.1 >nul & start "" "%s"`, exe))
	cmd.Dir = filepath.Dir(exe)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	_ = cmd.Start()
	os.Exit(0)
	return nil
}

func (a *App) CleanupOldExe() {
	if exe, err := os.Executable(); err == nil {
		_ = os.Remove(exe + ".old")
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
