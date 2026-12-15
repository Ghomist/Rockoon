package ballance

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"rockoon/internal/fsutil"
)

type ConfigEntry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Datatype    string `json:"datatype"`
	Value       string `json:"value"`
}

type ModConfig struct {
	Categories map[string]string        `json:"categories"`
	Entries    map[string][]ConfigEntry `json:"entries"`
	// Order lists categories as they appear in the file (JSON objects have no order).
	Order []string `json:"order,omitempty"`
}

// splitLines splits text into lines and reports the line ending it used, so a
// rewrite keeps CRLF files CRLF.
func splitLines(data []byte) ([]string, string) {
	text := string(data)
	eol := "\n"
	if strings.Contains(text, "\r\n") {
		eol = "\r\n"
		text = strings.ReplaceAll(text, "\r\n", "\n")
	}
	return strings.Split(text, "\n"), eol
}

// writeIfChanged writes atomically, skipping the write when nothing changed
// (profile switches rewrite every config; most of them are identical).
func writeIfChanged(path string, data []byte) error {
	if old, err := os.ReadFile(path); err == nil && string(old) == string(data) {
		return nil
	}
	return fsutil.WriteFileAtomic(path, data, 0o644)
}

// ── Player.ini ─────────────────────────────────────────────

func iniSection(line string) (string, bool) {
	t := strings.TrimSpace(line)
	if !strings.HasPrefix(t, "[") {
		return "", false
	}
	if end := strings.Index(t, "]"); end > 0 {
		return strings.TrimSpace(t[1:end]), true
	}
	return "", false
}

func ReadLaunchConfig(path string) (map[string]map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	lines, _ := splitLines(data)
	configMap := make(map[string]map[string]string)
	var current map[string]string
	for _, line := range lines {
		if name, ok := iniSection(line); ok {
			if configMap[name] == nil {
				configMap[name] = make(map[string]string)
			}
			current = configMap[name]
			continue
		}
		t := strings.TrimSpace(line)
		if current == nil || t == "" || t[0] == ';' || t[0] == '#' {
			continue
		}
		if idx := strings.IndexByte(t, '='); idx != -1 {
			current[strings.TrimSpace(t[:idx])] = strings.TrimSpace(t[idx+1:])
		}
	}
	return configMap, nil
}

// SaveLaunchConfig updates Player.ini in place: changed values are replaced on
// their own line, comments / order / unknown lines stay as they are, and keys
// the file does not have yet are appended to their section.
func SaveLaunchConfig(path string, cfg map[string]map[string]string) error {
	var lines []string
	eol := "\r\n" // Player.ini is a Windows file
	if data, err := os.ReadFile(path); err == nil {
		lines, eol = splitLines(data)
		if len(lines) > 0 && lines[len(lines)-1] == "" {
			lines = lines[:len(lines)-1]
		}
	}

	written := make(map[string]map[string]bool)
	// sectionEnd[name] = index after the last key line of that section
	sectionEnd := make(map[string]int)
	var order []string
	section := ""
	for i, line := range lines {
		if name, ok := iniSection(line); ok {
			section = name
			if _, seen := sectionEnd[name]; !seen {
				order = append(order, name)
			}
			sectionEnd[name] = i + 1
			continue
		}
		t := strings.TrimSpace(line)
		idx := strings.IndexByte(t, '=')
		if section == "" || idx == -1 || t[0] == ';' || t[0] == '#' {
			continue
		}
		sectionEnd[section] = i + 1
		key := strings.TrimSpace(t[:idx])
		val, ok := cfg[section][key]
		if !ok {
			continue
		}
		if written[section] == nil {
			written[section] = make(map[string]bool)
		}
		written[section][key] = true
		if strings.TrimSpace(t[idx+1:]) != val {
			lines[i] = key + "=" + val
		}
	}

	// Keys missing from the file, grouped per section, inserted after the
	// section's last key (back to front so earlier indices stay valid).
	type insert struct {
		at    int
		lines []string
	}
	var inserts []insert
	var newSections []string
	names := make([]string, 0, len(cfg))
	for name := range cfg {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		var add []string
		keys := make([]string, 0, len(cfg[name]))
		for k := range cfg[name] {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if !written[name][k] {
				add = append(add, k+"="+cfg[name][k])
			}
		}
		if at, ok := sectionEnd[name]; ok {
			if len(add) > 0 {
				inserts = append(inserts, insert{at, add})
			}
		} else {
			newSections = append(newSections, "["+name+"]")
			newSections = append(newSections, add...)
		}
	}
	sort.Slice(inserts, func(i, j int) bool { return inserts[i].at > inserts[j].at })
	for _, ins := range inserts {
		lines = append(lines[:ins.at], append(ins.lines, lines[ins.at:]...)...)
	}
	lines = append(lines, newSections...)
	return writeIfChanged(path, []byte(strings.Join(lines, eol)+eol))
}

// ── BML / BML+ mod configs (ModLoader/Configs/*.cfg) ──────

// modEntry parses `<type> <name> <value…>`; the value may be empty or contain
// spaces (string entries).
func modEntry(line string) (datatype, name, value string, ok bool) {
	parts := strings.SplitN(strings.TrimSpace(line), " ", 3)
	if len(parts) < 2 || len(parts[0]) != 1 {
		return "", "", "", false
	}
	if len(parts) == 3 {
		value = parts[2]
	}
	return parts[0], parts[1], value, true
}

func ReadModConfig(path string) (ModConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return ModConfig{}, err
	}
	cfg := ModConfig{
		Categories: make(map[string]string),
		Entries:    make(map[string][]ConfigEntry),
	}
	lines, _ := splitLines(data)
	currentCategory := ""
	inCategory := false
	description := ""
	for _, line := range lines {
		t := strings.TrimSpace(line)
		switch {
		case t == "":
			continue
		case strings.HasPrefix(t, "#"):
			description = strings.TrimSpace(strings.TrimPrefix(t, "#"))
		case strings.HasSuffix(t, "{"):
			currentCategory = strings.TrimSpace(strings.TrimSuffix(t, "{"))
			inCategory = true
			if _, seen := cfg.Entries[currentCategory]; !seen {
				cfg.Order = append(cfg.Order, currentCategory)
				cfg.Entries[currentCategory] = []ConfigEntry{}
			}
			cfg.Categories[currentCategory] = description
			description = ""
		case strings.HasPrefix(t, "}"):
			inCategory = false
			description = ""
		case inCategory:
			if dt, name, value, ok := modEntry(t); ok {
				cfg.Entries[currentCategory] = append(cfg.Entries[currentCategory], ConfigEntry{
					Name: name, Description: description, Datatype: dt, Value: value,
				})
			}
			description = ""
		}
	}
	return cfg, nil
}

// SaveModConfig writes cfg back. An existing file is patched in place — only
// the values of known entries change, so header, comments, order and anything
// this parser does not understand survive. Without a file a fresh one in BML's
// layout is generated.
func SaveModConfig(path string, cfg ModConfig) error {
	data, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		return writeIfChanged(path, []byte(renderModConfig(cfg)))
	}

	values := make(map[string]map[string]string)
	for cat, entries := range cfg.Entries {
		values[cat] = make(map[string]string, len(entries))
		for _, e := range entries {
			values[cat][e.Name] = e.Value
		}
	}

	lines, eol := splitLines(data)
	currentCategory := ""
	inCategory := false
	seen := make(map[string]map[string]bool)
	closeLine := make(map[string]int) // category → index of its closing "}"
	for i, line := range lines {
		t := strings.TrimSpace(line)
		switch {
		case t == "" || strings.HasPrefix(t, "#"):
		case strings.HasSuffix(t, "{"):
			currentCategory = strings.TrimSpace(strings.TrimSuffix(t, "{"))
			inCategory = true
			if seen[currentCategory] == nil {
				seen[currentCategory] = make(map[string]bool)
			}
		case strings.HasPrefix(t, "}"):
			if inCategory {
				closeLine[currentCategory] = i
			}
			inCategory = false
		case inCategory:
			dt, name, value, ok := modEntry(t)
			if !ok {
				continue
			}
			seen[currentCategory][name] = true
			next, known := values[currentCategory][name]
			if !known || next == value {
				continue
			}
			indent := line[:len(line)-len(strings.TrimLeft(line, " \t"))]
			lines[i] = strings.TrimRight(fmt.Sprintf("%s%s %s %s", indent, dt, name, next), " ")
		}
	}

	// Entries the file doesn't have yet (the launcher may write a mod's
	// settings before that mod version ever ran) are added in BML's layout:
	// inside their category when it exists, otherwise as a new category.
	type insert struct {
		at    int
		lines []string
	}
	var inserts []insert
	var appended []string
	for _, cat := range categoryOrder(cfg) {
		var add []string
		for _, e := range cfg.Entries[cat] {
			if seen[cat][e.Name] {
				continue
			}
			add = append(add, "\t# "+e.Description,
				strings.TrimRight(fmt.Sprintf("\t%s %s %s", e.Datatype, e.Name, e.Value), " "), "")
		}
		if len(add) == 0 {
			continue
		}
		if at, ok := closeLine[cat]; ok {
			inserts = append(inserts, insert{at, add})
		} else if seen[cat] == nil {
			appended = append(appended, "# "+cfg.Categories[cat], cat+" {", "")
			appended = append(appended, add...)
			appended = append(appended, "}", "")
		}
	}
	sort.Slice(inserts, func(i, j int) bool { return inserts[i].at > inserts[j].at })
	for _, ins := range inserts {
		lines = append(lines[:ins.at], append(ins.lines, lines[ins.at:]...)...)
	}
	if len(appended) > 0 {
		for len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "" {
			lines = lines[:len(lines)-1]
		}
		lines = append(lines, "")
		lines = append(lines, appended...)
	}
	return writeIfChanged(path, []byte(strings.Join(lines, eol)))
}

// categoryOrder lists cfg's categories: cfg.Order first, then the rest sorted.
func categoryOrder(cfg ModConfig) []string {
	order := make([]string, 0, len(cfg.Entries))
	listed := make(map[string]bool, len(cfg.Order))
	for _, c := range cfg.Order {
		if _, ok := cfg.Entries[c]; ok && !listed[c] {
			order = append(order, c)
			listed[c] = true
		}
	}
	var rest []string
	for c := range cfg.Entries {
		if !listed[c] {
			rest = append(rest, c)
		}
	}
	sort.Strings(rest)
	return append(order, rest...)
}

func renderModConfig(cfg ModConfig) string {
	order := append([]string(nil), cfg.Order...)
	listed := make(map[string]bool, len(order))
	for _, c := range order {
		listed[c] = true
	}
	var rest []string
	for c := range cfg.Entries {
		if !listed[c] {
			rest = append(rest, c)
		}
	}
	sort.Strings(rest)
	order = append(order, rest...)

	var b strings.Builder
	b.WriteString("# Configuration File\n\n")
	for _, cat := range order {
		entries, ok := cfg.Entries[cat]
		if !ok {
			continue
		}
		fmt.Fprintf(&b, "# %s\n%s {\n\n", cfg.Categories[cat], cat)
		for _, e := range entries {
			fmt.Fprintf(&b, "\t# %s\n\t%s %s %s\n\n", e.Description, e.Datatype, e.Name, e.Value)
		}
		b.WriteString("}\n\n")
	}
	return b.String()
}
