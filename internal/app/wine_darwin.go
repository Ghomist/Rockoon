//go:build !windows

package app

import (
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	winePrefixRevision   = 2
	wineRuntimeMarker    = ".rockoon-runtime.json"
	winePrefixMarkerFile = ".rockoon-prefix.json"
)

var winePrefixRegistry = []struct {
	key, name, value string
}{
	{`HKCU\Software\Wine\X11 Driver`, "EmulateModeset", "Y"},
	{`HKCU\Software\Wine\Mac Driver`, "LeftOptionIsAlt", "y"},
	{`HKCU\Software\Wine\Mac Driver`, "RightOptionIsAlt", "y"},
}

var (
	winePrefixMu  sync.Mutex
	wineInstallMu sync.Mutex
)

type wineConfig struct {
	CustomPath *string `json:"customPath,omitempty"`
}

type winePrefixMarker struct {
	WineVersion string `json:"wineVersion"`
	Revision    uint32 `json:"revision"`
}

type wineRuntimeManifest struct {
	Version string `json:"version"`
	Sha256  string `json:"sha256"`
}

func wineDataDir() string {
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "Rockoon", "wine")
	}
	return filepath.Join(os.TempDir(), "rockoon", "wine")
}

func wineBuiltinRoot() string {
	return filepath.Join(wineDataDir(), "runtime")
}

func winePrefixDir() string {
	return filepath.Join(wineDataDir(), "prefix")
}

func wineLogPath() string {
	dir := wineDataDir()
	if runtime.GOOS == "darwin" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			dir = filepath.Join(home, "Library", "Logs", "Rockoon")
		}
	}
	_ = os.MkdirAll(dir, 0o755)
	return filepath.Join(dir, "wine.log")
}

// wineResource locates a bundled Wine asset inside Rockoon.app/Contents/Resources/wine/<name>,
// falling back to build/darwin/wine/<name> in local dev runs.
func wineResource(name string) (string, bool) {
	var candidates []string
	if bundle, ok := macAppBundlePath(); ok {
		candidates = append(candidates, filepath.Join(bundle, "Contents", "Resources", "wine", name))
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "..", "Resources", "wine", name),
			filepath.Join(exeDir, "wine", name),
		)
	}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(cwd, "build", "darwin", "wine", name))
	}
	for _, p := range candidates {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, true
		}
	}
	return "", false
}

func readJSONFile[T any](path string) (T, bool) {
	var v T
	data, err := os.ReadFile(path)
	if err != nil {
		return v, false
	}
	if err := json.Unmarshal(data, &v); err != nil {
		return v, false
	}
	return v, true
}

func bundledWine() (string, wineRuntimeManifest, bool) {
	archive, ok := wineResource("wine-runtime.tar.xz")
	if !ok {
		return "", wineRuntimeManifest{}, false
	}
	manifestPath, ok := wineResource("runtime.json")
	if !ok {
		return "", wineRuntimeManifest{}, false
	}
	manifest, ok := readJSONFile[wineRuntimeManifest](manifestPath)
	if !ok || manifest.Version == "" {
		return "", wineRuntimeManifest{}, false
	}
	return archive, manifest, true
}

func isRegularFile(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

func wineBuiltinCurrent() bool {
	root := wineBuiltinRoot()
	if !isRegularFile(filepath.Join(root, "bin", "wine")) {
		return false
	}
	_, manifest, ok := bundledWine()
	if !ok {
		return true
	}
	marker, ok := readJSONFile[wineRuntimeManifest](filepath.Join(root, wineRuntimeMarker))
	return ok && marker == manifest
}

func readWineConfig() wineConfig {
	cfg, _ := readJSONFile[wineConfig](filepath.Join(wineDataDir(), "config.json"))
	return cfg
}

func normalizeWineRoot(p string) (string, bool) {
	candidates := []string{
		p,
		filepath.Join(p, "Contents", "Resources", "wine"),
		filepath.Dir(filepath.Dir(p)),
	}
	for _, c := range candidates {
		if c == "" || !filepath.IsAbs(c) {
			continue
		}
		if isRegularFile(filepath.Join(c, "bin", "wine")) {
			return c, true
		}
	}
	return "", false
}

func resolveWine() (string, string, bool) {
	cfg := readWineConfig()
	if cfg.CustomPath != nil && strings.TrimSpace(*cfg.CustomPath) != "" {
		if root, ok := normalizeWineRoot(*cfg.CustomPath); ok {
			return root, "custom", true
		}
		return "", "", false
	}
	if wineBuiltinCurrent() {
		return wineBuiltinRoot(), "builtin", true
	}
	return "", "", false
}

func wineVersion(root string) string {
	cmd := exec.Command(filepath.Join(root, "bin", "wine"), "--version")
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	v := strings.TrimSpace(string(out))
	return strings.TrimPrefix(v, "wine-")
}

func rosettaOK() bool {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		return true
	}
	return exec.Command("/usr/bin/arch", "-x86_64", "/usr/bin/true").Run() == nil
}

func readPrefixMarker() (winePrefixMarker, bool) {
	return readJSONFile[winePrefixMarker](filepath.Join(winePrefixDir(), winePrefixMarkerFile))
}

func expectedPrefixMarker(root string) winePrefixMarker {
	return winePrefixMarker{
		WineVersion: wineVersion(root),
		Revision:    winePrefixRevision,
	}
}

func buildWineCommand(root, program string, appendLog bool, args ...string) (*exec.Cmd, *os.File) {
	cmd := exec.Command(filepath.Join(root, "bin", program), args...)
	env := os.Environ()
	env = append(env, "WINEPREFIX="+winePrefixDir())
	if os.Getenv("WINEDEBUG") == "" {
		env = append(env, "WINEDEBUG=-all")
	}
	env = append(env, "WINEDLLOVERRIDES=mscoree,mshtml=;winemenubuilder.exe=d")
	cmd.Env = env

	flags := os.O_CREATE | os.O_WRONLY
	if appendLog {
		flags |= os.O_APPEND
	} else {
		flags |= os.O_TRUNC
	}
	logFile, err := os.OpenFile(wineLogPath(), flags, 0o644)
	if err == nil {
		cmd.Stdout = logFile
		cmd.Stderr = logFile
	}
	return cmd, logFile
}

func runWineLogged(root, program string, args ...string) error {
	cmd, logFile := buildWineCommand(root, program, true, args...)
	if logFile != nil {
		defer logFile.Close()
	}
	err := cmd.Run()
	if err != nil {
		log.Printf("[WARN] wine %s %v exited with: %v", program, args, err)
	}
	return nil
}

func ensureWinePrefix(root string) error {
	winePrefixMu.Lock()
	defer winePrefixMu.Unlock()

	expected := expectedPrefixMarker(root)
	if expected.WineVersion == "" {
		return fmt.Errorf("Wine 无法运行：%s", filepath.Join(root, "bin", "wine"))
	}
	prefix := winePrefixDir()
	marker, hasMarker := readPrefixMarker()
	if hasMarker && marker == expected && isRegularFile(filepath.Join(prefix, "system.reg")) {
		return nil
	}

	if err := os.MkdirAll(prefix, 0o755); err != nil {
		return err
	}
	fresh := !isRegularFile(filepath.Join(prefix, "system.reg"))
	sameWine := hasMarker && marker.WineVersion == expected.WineVersion
	action := "Updating"
	if fresh {
		action = "Creating"
	}
	log.Printf("[INFO] %s wine prefix %s with wine %s (registry r%d)", action, prefix, expected.WineVersion, winePrefixRevision)

	if fresh || !sameWine {
		bootFlag := "-u"
		if fresh {
			bootFlag = "--init"
		}
		_ = runWineLogged(root, "wine", "wineboot", bootFlag)
	}
	for _, item := range winePrefixRegistry {
		_ = runWineLogged(root, "wine", "reg", "add", item.key, "/v", item.name, "/t", "REG_SZ", "/d", item.value, "/f")
	}
	_ = runWineLogged(root, "wineserver", "-w")

	if !isRegularFile(filepath.Join(prefix, "system.reg")) {
		return fmt.Errorf("Wine 前缀初始化失败，详见日志：%s", wineLogPath())
	}
	raw, _ := json.MarshalIndent(expected, "", "  ")
	return os.WriteFile(filepath.Join(prefix, winePrefixMarkerFile), raw, 0o644)
}

func findWineRoot(dir string, depth int) (string, bool) {
	if isRegularFile(filepath.Join(dir, "bin", "wine")) {
		return dir, true
	}
	if depth <= 0 {
		return "", false
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	var dirs []string
	for _, e := range entries {
		if e.IsDir() {
			dirs = append(dirs, filepath.Join(dir, e.Name()))
		}
	}
	sort.Strings(dirs)
	for _, d := range dirs {
		if found, ok := findWineRoot(d, depth-1); ok {
			return found, true
		}
	}
	return "", false
}

func gameWineCommand(exe string) (*exec.Cmd, *os.File, bool, error) {
	root, _, ok := resolveWine()
	if !ok {
		return nil, nil, false, fmt.Errorf("还没有安装 Wine 运行环境")
	}
	if !rosettaOK() {
		return nil, nil, false, fmt.Errorf("需要先安装 Rosetta 2")
	}
	marker, hasMarker := readPrefixMarker()
	if !hasMarker || marker != expectedPrefixMarker(root) {
		return nil, nil, false, fmt.Errorf("Wine 运行环境还没有初始化")
	}
	if launcher, ok := wineResource("BallanceLauncher.exe"); ok {
		cmd, logFile := buildWineCommand(root, "wine", false, launcher, ToWindowsPath(exe))
		return cmd, logFile, true, nil
	}
	log.Printf("[WARN] BallanceLauncher.exe is missing, starting the game directly")
	cmd, logFile := buildWineCommand(root, "wine", false, exe)
	return cmd, logFile, false, nil
}

func (a *App) WineStatus() WineStatus {
	root, src, hasWine := resolveWine()
	var ver string
	if hasWine {
		ver = wineVersion(root)
	}
	prefix := winePrefixDir()
	marker, hasMarker := readPrefixMarker()
	prefixReady := ver != "" && hasMarker && marker.WineVersion == ver && marker.Revision == winePrefixRevision && isRegularFile(filepath.Join(prefix, "system.reg"))

	st := WineStatus{
		Required:    true,
		Installed:   hasWine && ver != "",
		PrefixReady: prefixReady,
		Prefix:      &prefix,
		Rosetta:     rosettaOK(),
		CustomPath:  readWineConfig().CustomPath,
	}
	if hasWine {
		st.Source = &src
		st.Path = &root
	}
	if ver != "" {
		st.Version = &ver
	}
	if _, manifest, ok := bundledWine(); ok {
		bv := manifest.Version
		st.BundledVersion = &bv
	}
	return st
}

func (a *App) InstallWine(reinstall bool) (WineStatus, error) {
	wineInstallMu.Lock()
	defer wineInstallMu.Unlock()

	archive, manifest, ok := bundledWine()
	if !ok {
		return a.WineStatus(), fmt.Errorf("这个启动器没有附带 Wine（构建时要先跑 pnpm fetch:wine），可以在设置里指定一个已有的 Wine")
	}
	target := wineBuiltinRoot()
	if reinstall || !wineBuiltinCurrent() {
		if a.ctx != nil {
			wailsRuntime.EventsEmit(a.ctx, "wine-install:phase", "importing")
		}
		dir := wineDataDir()
		staging := filepath.Join(dir, ".staging")
		_ = os.RemoveAll(staging)
		if err := os.MkdirAll(staging, 0o755); err != nil {
			return a.WineStatus(), err
		}
		cleanupErr := func(err error) (WineStatus, error) {
			_ = os.RemoveAll(staging)
			return a.WineStatus(), err
		}

		out, err := exec.Command("/usr/bin/tar", "-xf", archive, "-C", staging).CombinedOutput()
		if err != nil {
			msg := strings.TrimSpace(string(out))
			if msg == "" {
				msg = err.Error()
			}
			return cleanupErr(fmt.Errorf("解压 Wine 失败：%s", msg))
		}
		found, ok := findWineRoot(staging, 2)
		if !ok {
			return cleanupErr(fmt.Errorf("压缩包里没有找到 Wine（bin/wine）"))
		}
		if wineVersion(found) == "" {
			return cleanupErr(fmt.Errorf("Wine 在本机上运行不了（Apple 芯片需要 Rosetta 2）"))
		}
		if _, err := os.Stat(target); err == nil {
			if isRegularFile(filepath.Join(target, "bin", "wineserver")) {
				_ = runWineLogged(target, "wineserver", "-k")
			}
			if err := os.RemoveAll(target); err != nil {
				return cleanupErr(fmt.Errorf("无法替换旧的 Wine：%v", err))
			}
		}
		if err := os.Rename(found, target); err != nil {
			return cleanupErr(fmt.Errorf("安装 Wine 失败：%v", err))
		}
		_ = os.RemoveAll(staging)
		raw, _ := json.MarshalIndent(manifest, "", "  ")
		if err := os.WriteFile(filepath.Join(target, wineRuntimeMarker), raw, 0o644); err != nil {
			return a.WineStatus(), err
		}
		log.Printf("[INFO] Installed bundled wine %s into %s", manifest.Version, target)
	}

	if a.ctx != nil {
		wailsRuntime.EventsEmit(a.ctx, "wine-install:phase", "initializing")
	}
	root := target
	if resolved, _, ok := resolveWine(); ok {
		root = resolved
	}
	if err := ensureWinePrefix(root); err != nil {
		return a.WineStatus(), fmt.Errorf("Wine 已安装，但前缀初始化失败：%v", err)
	}
	return a.WineStatus(), nil
}

func (a *App) InstallRosetta() error {
	if rosettaOK() {
		return nil
	}
	out, err := exec.Command(
		"/usr/bin/osascript",
		"-e",
		`do shell script "/usr/sbin/softwareupdate --install-rosetta --agree-to-license" with administrator privileges`,
	).CombinedOutput()
	if rosettaOK() {
		return nil
	}
	stderr := strings.TrimSpace(string(out))
	if strings.Contains(stderr, "-128") {
		return fmt.Errorf("已取消")
	}
	if stderr == "" && err != nil {
		stderr = err.Error()
	}
	return fmt.Errorf("%s（也可以在「终端」里运行 softwareupdate --install-rosetta --agree-to-license）", stderr)
}

func (a *App) PrepareWinePrefix() (WineStatus, error) {
	root, _, ok := resolveWine()
	if !ok {
		return a.WineStatus(), fmt.Errorf("还没有安装 Wine 运行环境")
	}
	if err := ensureWinePrefix(root); err != nil {
		return a.WineStatus(), err
	}
	return a.WineStatus(), nil
}

func (a *App) ResetWinePrefix() (WineStatus, error) {
	root, _, ok := resolveWine()
	if !ok {
		return a.WineStatus(), fmt.Errorf("还没有安装 Wine 运行环境")
	}
	_ = runWineLogged(root, "wineserver", "-k")
	prefix := winePrefixDir()
	if _, err := os.Stat(prefix); err == nil {
		if err := os.RemoveAll(prefix); err != nil {
			return a.WineStatus(), err
		}
	}
	if err := ensureWinePrefix(root); err != nil {
		return a.WineStatus(), err
	}
	return a.WineStatus(), nil
}

func (a *App) SetCustomWine(path *string) (WineStatus, error) {
	var clean *string
	if path != nil && strings.TrimSpace(*path) != "" {
		trimmed := strings.TrimSpace(*path)
		if _, ok := normalizeWineRoot(trimmed); !ok {
			return a.WineStatus(), fmt.Errorf("这里没有找到 Wine（bin/wine）：%s", trimmed)
		}
		clean = &trimmed
	}
	dir := wineDataDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return a.WineStatus(), err
	}
	raw, _ := json.MarshalIndent(wineConfig{CustomPath: clean}, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "config.json"), raw, 0o644); err != nil {
		return a.WineStatus(), err
	}
	return a.WineStatus(), nil
}

func (a *App) OpenWineConfig() error {
	root, _, ok := resolveWine()
	if !ok {
		return fmt.Errorf("还没有安装 Wine 运行环境")
	}
	if err := ensureWinePrefix(root); err != nil {
		return err
	}
	cmd, logFile := buildWineCommand(root, "wine", true, "winecfg")
	if err := cmd.Start(); err != nil {
		if logFile != nil {
			logFile.Close()
		}
		return err
	}
	go func() {
		_ = cmd.Wait()
		if logFile != nil {
			logFile.Close()
		}
	}()
	return nil
}
