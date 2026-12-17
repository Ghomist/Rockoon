package ballance

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"

	"rockoon/internal/assets"
	"rockoon/internal/fsutil"
)

var skyDirections = []string{"Back", "Down", "Front", "Left", "Right"}
var skyOptionalDirections = []string{"Up"}
var skyLetters = []string{"X", "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M"}
var supportedCategories = []string{"map", "mod", "bmod", "bmodp", "sound", "sky", "texture", "tas", "x-patch"}

const skyPlaceholder = "X"

type BrpManifest struct {
	ManifestVersion int64    `json:"manifest_version"`
	Category        string   `json:"category"`
	Name            *string  `json:"name,omitempty"`
	Author          *string  `json:"author,omitempty"`
	Authors         []string `json:"authors,omitempty"`
	Description     *string  `json:"description,omitempty"`
	Dependencies    []string `json:"dependencies,omitempty"`
}

type BrpInfo struct {
	Manifest       BrpManifest `json:"manifest"`
	ContentEntries []string    `json:"contentEntries"`
	ContentFiles   []string    `json:"contentFiles"`
}

type BrpInstallResult struct {
	Manifest            BrpManifest `json:"manifest"`
	InstalledPaths      []string    `json:"installedPaths"`
	TargetDescription   string      `json:"targetDescription"`
	InstalledModFormats []string    `json:"installedModFormats"`
	ModLoader           string      `json:"modLoader"`
	ModVariantMismatch  bool        `json:"modVariantMismatch"`
}

func ValidateBrp(archivePath, instancePath string) (BrpInfo, error) {
	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return BrpInfo{}, err
	}
	defer zr.Close()

	allEntries := make([]string, 0, len(zr.File))
	for _, f := range zr.File {
		allEntries = append(allEntries, f.Name)
	}

	// V7: no path traversal
	for _, n := range allEntries {
		if strings.HasPrefix(n, "/") || strings.Contains(n, "..") {
			return BrpInfo{}, fmt.Errorf("V7: 包含非法路径：%s", n)
		}
	}

	// V1: manifest.json file at root
	hasManifest := false
	for _, n := range allEntries {
		if strings.HasPrefix(n, "manifest.json/") {
			return BrpInfo{}, fmt.Errorf("V1: manifest.json 是目录而非文件")
		}
		if n == "manifest.json" {
			hasManifest = true
		}
	}
	if !hasManifest {
		return BrpInfo{}, fmt.Errorf("V1: 根目录下不存在 manifest.json")
	}

	// V5: content/ directory exists
	hasContent := false
	for _, n := range allEntries {
		if n == "content/" || strings.HasPrefix(n, "content/") {
			hasContent = true
			break
		}
	}
	if !hasContent {
		return BrpInfo{}, fmt.Errorf("V5: 根目录下不存在 content/ 目录")
	}

	// V6: root has ONLY manifest.json + content
	topLevel := make(map[string]struct{})
	for _, n := range allEntries {
		first := strings.SplitN(n, "/", 2)[0]
		if first != "" {
			topLevel[first] = struct{}{}
		}
	}
	if len(topLevel) != 2 {
		extras := make([]string, 0, len(topLevel))
		for k := range topLevel {
			extras = append(extras, k)
		}
		return BrpInfo{}, fmt.Errorf("V6: 根目录下包含 manifest.json/content/ 以外的条目：%v", extras)
	}
	if _, ok := topLevel["manifest.json"]; !ok {
		return BrpInfo{}, fmt.Errorf("V6: 缺少 manifest.json")
	}
	if _, ok := topLevel["content"]; !ok {
		return BrpInfo{}, fmt.Errorf("V6: 缺少 content/")
	}

	manifest, err := readBrpManifest(&zr.Reader)
	if err != nil {
		return BrpInfo{}, err
	}
	if manifest.ManifestVersion != 1 {
		return BrpInfo{}, fmt.Errorf("V3: manifest_version 必须为 1，实际为 %d", manifest.ManifestVersion)
	}
	if manifest.Category == "" || !slices.Contains(supportedCategories, manifest.Category) {
		return BrpInfo{}, fmt.Errorf("V4: 不支持的 category：%s", manifest.Category)
	}
	for _, d := range manifest.Dependencies {
		if d == "" {
			return BrpInfo{}, fmt.Errorf("V17: dependencies 中包含空字符串")
		}
	}

	contentFiles := make([]string, 0)
	for _, n := range allEntries {
		if rest, ok := strings.CutPrefix(n, "content/"); ok {
			if rest != "" && !strings.HasSuffix(rest, "/") {
				contentFiles = append(contentFiles, rest)
			}
		}
	}
	if len(contentFiles) == 0 {
		return BrpInfo{}, fmt.Errorf("V8: content/ 目录为空")
	}

	firstLevel := make([]string, 0)
	seen := make(map[string]struct{})
	for _, n := range allEntries {
		if rest, ok := strings.CutPrefix(n, "content/"); ok && rest != "" {
			first := strings.SplitN(rest, "/", 2)[0]
			if first != "" {
				if _, exists := seen[first]; !exists {
					seen[first] = struct{}{}
					firstLevel = append(firstLevel, first)
				}
			}
		}
	}

	switch manifest.Category {
	case "map":
		err = validateMap(contentFiles, firstLevel)
	case "mod":
		err = validateMod(contentFiles, firstLevel, &manifest)
	case "bmod":
		err = validateModLike(contentFiles, firstLevel, &manifest, []string{"bmod", "zip"})
	case "bmodp":
		err = validateModLike(contentFiles, firstLevel, &manifest, []string{"bmodp", "zip"})
	case "sound":
		err = validateSound(contentFiles, instancePath)
	case "sky":
		err = validateSky(contentFiles)
	case "texture":
		err = validateTexture(contentFiles, instancePath)
	case "tas":
		err = validateTas(contentFiles)
	case "x-patch":
		err = nil
	}
	if err != nil {
		return BrpInfo{}, err
	}

	return BrpInfo{
		Manifest:       manifest,
		ContentEntries: firstLevel,
		ContentFiles:   contentFiles,
	}, nil
}

func validateMod(contentFiles, firstLevel []string, manifest *BrpManifest) error {
	if len(firstLevel) == 0 || len(firstLevel) > 2 {
		return fmt.Errorf("V10/V11: mod 类型要求 content/ 根目录下 1~2 个条目，实际 %d 个", len(firstLevel))
	}
	var seen []string
	for _, entry := range firstLevel {
		isDir := false
		prefix := entry + "/"
		for _, f := range contentFiles {
			if strings.HasPrefix(f, prefix) {
				isDir = true
				break
			}
		}
		if isDir {
			if manifest.Name == nil {
				return fmt.Errorf("V12: 目录形式要求 manifest.name 必填，且等于目录名「%s」", entry)
			}
			if *manifest.Name != entry {
				return fmt.Errorf("V12: 目录名「%s」必须等于 manifest.name「%s」", entry, *manifest.Name)
			}
			continue
		}
		lower := strings.ToLower(entry)
		var ext string
		switch {
		case strings.HasSuffix(lower, ".bmodp") || strings.HasSuffix(lower, ".bmodp.zip"):
			ext = "bmodp"
		case strings.HasSuffix(lower, ".bmod") || strings.HasSuffix(lower, ".bmod.zip"):
			ext = "bmod"
		case strings.HasSuffix(lower, ".zip"):
			continue
		default:
			return fmt.Errorf("V10/V11: mod 类型条目必须是 .bmod/.bmodp/.zip，实际：%s", entry)
		}
		if slices.Contains(seen, ext) {
			return fmt.Errorf("V10/V11: mod 类型不允许两份同为 %s 的产物", ext)
		}
		seen = append(seen, ext)
	}
	return nil
}

func validateMap(contentFiles, firstLevel []string) error {
	if len(firstLevel) != 1 {
		return fmt.Errorf("V9: map 类型要求 content/ 根目录下有且仅有一个文件，实际 %d 个", len(firstLevel))
	}
	name := firstLevel[0]
	if strings.ContainsAny(name, `/\`) {
		return fmt.Errorf("V9: map 类型不允许子目录")
	}
	if !matchesExt(name, []string{"nmo", "cmo"}) {
		return fmt.Errorf("V9: map 文件必须是 .nmo 或 .cmo，实际：%s", name)
	}
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V9: map 类型不允许 content/ 下存在子目录文件")
		}
	}
	return nil
}

func validateModLike(contentFiles, firstLevel []string, manifest *BrpManifest, allowedExts []string) error {
	if len(firstLevel) != 1 {
		return fmt.Errorf("V10/V11: content/ 根目录下有且仅有一个条目，实际 %d 个", len(firstLevel))
	}
	entry := firstLevel[0]
	prefix := entry + "/"
	isDir := false
	for _, f := range contentFiles {
		if strings.HasPrefix(f, prefix) {
			isDir = true
			break
		}
	}
	if isDir {
		if manifest.Name == nil {
			return fmt.Errorf("V12: 目录形式要求 manifest.name 必填，且等于目录名「%s」", entry)
		}
		if *manifest.Name != entry {
			return fmt.Errorf("V12: 目录名「%s」必须等于 manifest.name「%s」", entry, *manifest.Name)
		}
		return nil
	}
	if !matchesExt(entry, allowedExts) {
		return fmt.Errorf("V10/V11: 文件扩展名必须是 %v 之一，实际：%s", allowedExts, entry)
	}
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V10/V11: 单文件形式不允许 content/ 下存在子目录")
		}
	}
	return nil
}

// validateTas: BallanceTAS recordings, flat .tas files only (download-site rule V22).
func validateTas(contentFiles []string) error {
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V22: tas 类型 content/ 不允许子目录")
		}
		if !matchesExt(f, []string{"tas"}) {
			return fmt.Errorf("V22: tas 类型仅允许 .tas 文件：%s", f)
		}
	}
	return nil
}

func validateSound(contentFiles []string, instancePath string) error {
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V13: sound 类型 content/ 不允许子目录")
		}
		if !matchesExt(f, []string{"wav"}) {
			return fmt.Errorf("V13: sound 类型仅允许 .wav 文件：%s", f)
		}
	}
	vanilla := listVanillaFilenames(instancePath, "Sounds")
	for _, f := range contentFiles {
		if _, ok := vanilla[strings.ToLower(f)]; !ok {
			return fmt.Errorf("V13: 文件名「%s」不存在于原版 Sounds/ 中", f)
		}
	}
	return nil
}

func validateSky(contentFiles []string) error {
	present := make(map[string]struct{})
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V14: sky 类型 content/ 不允许子目录")
		}
		if !strings.HasSuffix(strings.ToLower(f), ".bmp") {
			return fmt.Errorf("V14: sky 文件必须是 .bmp：%s", f)
		}
		stem := f[:len(f)-4]
		parts := strings.Split(stem, "_")
		if len(parts) != 3 || parts[0] != "Sky" || !slices.Contains(skyLetters, strings.ToUpper(parts[1])) {
			return fmt.Errorf("V14: sky 文件名必须形如 Sky_X_{方向}.bmp（X 为占位符或 A–M 关卡字母）：%s", f)
		}
		suffix := parts[2]
		if !slices.Contains(skyDirections, suffix) && !slices.Contains(skyOptionalDirections, suffix) {
			return fmt.Errorf("V14: sky 方向必须是 %v（可选 %v）之一，实际：%s", skyDirections, skyOptionalDirections, suffix)
		}
		present[suffix] = struct{}{}
	}
	for _, d := range skyDirections {
		if _, ok := present[d]; !ok {
			return fmt.Errorf("V15: sky 缺少方向贴图：Sky_X_%s.bmp", d)
		}
	}
	return nil
}

func validateTexture(contentFiles []string, instancePath string) error {
	for _, f := range contentFiles {
		if strings.Contains(f, "/") {
			return fmt.Errorf("V16: texture 类型 content/ 不允许子目录")
		}
	}
	vanilla := listVanillaFilenames(instancePath, "Textures")
	for _, f := range contentFiles {
		if _, ok := vanilla[strings.ToLower(f)]; !ok {
			return fmt.Errorf("V16: 文件名「%s」不存在于原版 Textures/ 中", f)
		}
	}
	return nil
}

func InstallBrp(archivePath, instancePath string, skyLetter string) (BrpInstallResult, error) {
	info, err := ValidateBrp(archivePath, instancePath)
	if err != nil {
		return BrpInstallResult{}, err
	}

	effectiveSkyLetter := ""
	if skyLetter != "" && info.Manifest.Category == "sky" {
		upper := strings.ToUpper(strings.TrimSpace(skyLetter))
		if !slices.Contains(skyLetters, upper) {
			return BrpInstallResult{}, fmt.Errorf("天空盒目标关卡字母非法：%s（应为 A–L 或 M）", upper)
		}
		if upper != skyPlaceholder {
			effectiveSkyLetter = upper
		}
	}

	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return BrpInstallResult{}, err
	}
	defer zr.Close()

	targetDir, targetDesc := targetForCategory(info.Manifest.Category, instancePath)
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return BrpInstallResult{}, err
	}

	modLoader := detectModLoader(instancePath)
	availableFormats := modArtifacts(&info)
	modFormats := make([]string, 0)
	modVariantMismatch := false
	if info.Manifest.Category == "mod" {
		prefer := ""
		switch modLoader {
		case "bml":
			prefer = "bmod"
		case "bmlp":
			prefer = "bmodp"
		}
		switch {
		case prefer != "" && slices.Contains(availableFormats, prefer):
			modFormats = append(modFormats, prefer)
		case prefer != "" && len(availableFormats) == 0:
			// plain zip, install as-is without mismatch
		case prefer != "":
			modFormats = append(modFormats, availableFormats...)
			modVariantMismatch = true
		default:
			modFormats = append(modFormats, availableFormats...)
		}
	}

	cleanTarget := filepath.Clean(targetDir)
	installed := make([]string, 0)
	// Files are written next to their targets and only swapped in once the
	// whole package extracted fine, so a failure never leaves half a resource.
	var stage fsutil.Stage
	defer stage.Abort()
	installedSkySlots := make(map[string]struct{})
	installedSkyUpSlots := make(map[string]struct{})
	for _, entry := range zr.File {
		if strings.HasSuffix(entry.Name, "/") {
			continue
		}
		rel, ok := strings.CutPrefix(entry.Name, "content/")
		if !ok || rel == "" {
			continue
		}
		if len(modFormats) > 0 {
			if ext := modExtOf(rel); ext != "" && !slices.Contains(modFormats, ext) {
				continue
			}
		}
		if effectiveSkyLetter != "" && strings.HasPrefix(rel, "Sky_X_") {
			rel = "Sky_" + effectiveSkyLetter + "_" + rel[len("Sky_X_"):]
		}
		if info.Manifest.Category == "sky" && strings.HasSuffix(strings.ToLower(rel), ".bmp") {
			parts := strings.Split(rel[:len(rel)-4], "_")
			if len(parts) == 3 {
				slot := strings.ToUpper(parts[1])
				installedSkySlots[slot] = struct{}{}
				if strings.EqualFold(parts[2], "Up") {
					installedSkyUpSlots[slot] = struct{}{}
				}
			}
		}
		dest := filepath.Clean(filepath.Join(cleanTarget, filepath.FromSlash(rel)))
		if !strings.HasPrefix(strings.ToLower(dest), strings.ToLower(cleanTarget)+string(os.PathSeparator)) &&
			!strings.EqualFold(dest, cleanTarget) {
			return BrpInstallResult{}, fmt.Errorf("安装路径越界：%s", dest)
		}
		// A resource the user disabled stays disabled: update the .disable file
		// instead of adding a second, enabled copy next to it.
		if _, err := os.Stat(dest); os.IsNotExist(err) {
			if _, err := os.Stat(dest + ".disable"); err == nil {
				dest += ".disable"
			}
		}
		rc, err := entry.Open()
		if err != nil {
			return BrpInstallResult{}, err
		}
		out, err := stage.Create(dest)
		if err != nil {
			rc.Close()
			return BrpInstallResult{}, err
		}
		_, copyErr := io.Copy(out, rc)
		rc.Close()
		closeErr := out.Close()
		if copyErr != nil {
			return BrpInstallResult{}, copyErr
		}
		if closeErr != nil {
			return BrpInstallResult{}, closeErr
		}
		installed = append(installed, dest)
	}

	if err := stage.Commit(); err != nil {
		return BrpInstallResult{}, err
	}

	// Installing a 5-face skybox (without Up) clears any pre-existing Up texture
	// for the same slot so an earlier 6-face skybox's ceiling doesn't linger.
	if info.Manifest.Category == "sky" {
		for slot := range installedSkySlots {
			if _, hasUp := installedSkyUpSlots[slot]; !hasUp {
				removeSkyFace(cleanTarget, slot, "Up")
			}
		}
	}

	return BrpInstallResult{
		Manifest:            info.Manifest,
		InstalledPaths:      installed,
		TargetDescription:   targetDesc,
		InstalledModFormats: modFormats,
		ModLoader:           modLoader,
		ModVariantMismatch:  modVariantMismatch,
	}, nil
}

func detectModLoader(instance string) string {
	dir := filepath.Join(instance, "BuildingBlocks")
	if st, err := os.Stat(filepath.Join(dir, "BMLPlus.dll")); err == nil && !st.IsDir() {
		return "bmlp"
	}
	if st, err := os.Stat(filepath.Join(dir, "BML.dll")); err == nil && !st.IsDir() {
		return "bml"
	}
	return "none"
}

func modArtifacts(info *BrpInfo) []string {
	var formats []string
	for _, f := range info.ContentFiles {
		if ext := modExtOf(f); ext != "" && !slices.Contains(formats, ext) {
			formats = append(formats, ext)
		}
	}
	sort.Slice(formats, func(i, j int) bool {
		if formats[i] == "bmod" {
			return true
		}
		return false
	})
	return formats
}

func modExtOf(path string) string {
	lower := strings.ToLower(path)
	if strings.HasSuffix(lower, ".bmodp") || strings.HasSuffix(lower, ".bmodp.zip") {
		return "bmodp"
	}
	if strings.HasSuffix(lower, ".bmod") || strings.HasSuffix(lower, ".bmod.zip") {
		return "bmod"
	}
	return ""
}

func targetForCategory(category, instance string) (string, string) {
	switch category {
	case "map":
		return filepath.Join(instance, "ModLoader", "Maps"), "ModLoader/Maps/"
	case "mod", "bmod", "bmodp":
		return filepath.Join(instance, "ModLoader", "Mods"), "ModLoader/Mods/"
	case "sound":
		return filepath.Join(instance, "Sounds"), "Sounds/"
	case "sky":
		return filepath.Join(instance, "Textures", "Sky"), "Textures/Sky/"
	case "texture":
		return filepath.Join(instance, "Textures"), "Textures/"
	case "tas":
		// BallanceTAS 2.0 keeps its projects here (the legacy TASSupport used TASRecords/).
		return filepath.Join(instance, "ModLoader", "TAS"), "ModLoader/TAS/"
	default:
		return instance, "<game root>/"
	}
}

func readBrpManifest(zr *zip.Reader) (BrpManifest, error) {
	for _, f := range zr.File {
		if f.Name == "manifest.json" {
			rc, err := f.Open()
			if err != nil {
				return BrpManifest{}, fmt.Errorf("V2: 无法读取 manifest.json")
			}
			defer rc.Close()
			data, err := io.ReadAll(rc)
			if err != nil {
				return BrpManifest{}, err
			}
			var m BrpManifest
			if err := json.Unmarshal(data, &m); err != nil {
				return BrpManifest{}, fmt.Errorf("V2: manifest.json 不是合法 JSON：%v", err)
			}
			return m, nil
		}
	}
	return BrpManifest{}, fmt.Errorf("V2: 无法读取 manifest.json")
}

func matchesExt(name string, exts []string) bool {
	lower := strings.ToLower(name)
	for _, e := range exts {
		if strings.HasSuffix(lower, "."+e) {
			return true
		}
	}
	return false
}

// vanillaManifestNames maps a top-level folder ("Sounds", "Textures") to the
// lower-cased file names the original game ships there, from the embedded hash
// manifest — so a deleted original file can still be restored.
var vanillaManifestNames = sync.OnceValue(func() map[string]map[string]struct{} {
	out := make(map[string]map[string]struct{})
	var m struct {
		Files map[string]string `json:"files"`
	}
	if err := json.Unmarshal(assets.VanillaManifestJSON, &m); err != nil {
		return out
	}
	for rel := range m.Files {
		dir, name, ok := strings.Cut(rel, "/")
		if !ok || strings.Contains(name, "/") {
			continue
		}
		if out[dir] == nil {
			out[dir] = make(map[string]struct{})
		}
		out[dir][strings.ToLower(name)] = struct{}{}
	}
	return out
})

// listVanillaFilenames returns the lower-cased names a sound / texture package
// may replace in <instance>/<dir>: the original game's files plus whatever is
// already there (game folders are case-insensitive on Windows).
func listVanillaFilenames(instancePath, dir string) map[string]struct{} {
	out := make(map[string]struct{})
	for name := range vanillaManifestNames()[dir] {
		out[name] = struct{}{}
	}
	entries, err := os.ReadDir(filepath.Join(instancePath, dir))
	if err != nil {
		return out
	}
	for _, e := range entries {
		if !e.IsDir() {
			out[strings.ToLower(e.Name())] = struct{}{}
		}
	}
	return out
}

func removeSkyFace(dir, slot, face string) {
	target := "Sky_" + slot + "_" + face + ".bmp"
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if strings.EqualFold(entry.Name(), target) {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}
