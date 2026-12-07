package ballance

import (
	"fmt"
	"os"
	"strings"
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
}

func ReadLaunchConfig(path string) (map[string]map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	configMap := make(map[string]map[string]string)
	currentCategory := ""
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	for _, line := range lines {
		if strings.HasPrefix(line, "[") && len(line) >= 2 {
			end := strings.Index(line, "]")
			if end > 1 {
				currentCategory = strings.TrimSpace(line[1:end])
			} else {
				currentCategory = strings.TrimSpace(line[1 : len(line)-1])
			}
			if _, ok := configMap[currentCategory]; !ok {
				configMap[currentCategory] = make(map[string]string)
			}
		} else if idx := strings.IndexByte(line, '='); idx != -1 {
			if cat, ok := configMap[currentCategory]; ok {
				key := strings.TrimSpace(line[:idx])
				val := strings.TrimSpace(line[idx+1:])
				cat[key] = val
			}
		}
	}
	return configMap, nil
}

func SaveLaunchConfig(path string, cfg map[string]map[string]string) error {
	var b strings.Builder
	for category, items := range cfg {
		fmt.Fprintf(&b, "[%s]\n", category)
		for k, v := range items {
			fmt.Fprintf(&b, "%s=%s\n", k, v)
		}
	}
	return os.WriteFile(path, []byte(b.String()), 0o644)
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
	rawLines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	if len(rawLines) <= 1 {
		return cfg, nil
	}
	lines := rawLines[1:]
	currentCategory := ""
	currentDescription := ""
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasSuffix(line, "{") {
			currentCategory = strings.TrimSpace(strings.TrimSuffix(line, "{"))
			cfg.Categories[currentCategory] = currentDescription
			cfg.Entries[currentCategory] = []ConfigEntry{}
			continue
		}
		if strings.HasPrefix(line, "}") {
			currentCategory = ""
			continue
		}
		if strings.HasPrefix(line, "#") {
			currentDescription = strings.TrimSpace(strings.TrimPrefix(line, "#"))
			continue
		}
		parts := strings.Split(line, " ")
		if len(parts) != 3 {
			continue
		}
		if entries, ok := cfg.Entries[currentCategory]; ok {
			cfg.Entries[currentCategory] = append(entries, ConfigEntry{
				Name:        strings.TrimSpace(parts[1]),
				Description: currentDescription,
				Datatype:    strings.TrimSpace(parts[0]),
				Value:       strings.TrimSpace(parts[2]),
			})
		}
	}
	return cfg, nil
}

func SaveModConfig(path string, cfg ModConfig) error {
	var b strings.Builder
	for cat, entries := range cfg.Entries {
		if desc, ok := cfg.Categories[cat]; ok {
			fmt.Fprintf(&b, "# %s\n%s {\n\n", desc, cat)
			for _, e := range entries {
				fmt.Fprintf(&b, "\t# %s\n\t%s %s %s\n\n", e.Description, e.Datatype, e.Name, e.Value)
			}
			b.WriteString("}\n\n")
		}
	}
	return os.WriteFile(path, []byte(b.String()), 0o644)
}
