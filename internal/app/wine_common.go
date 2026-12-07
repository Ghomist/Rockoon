package app

import "strings"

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

// ToWindowsPath converts a Unix absolute path into Wine's Z:\ Windows path.
// Non-absolute strings are returned unchanged.
func ToWindowsPath(value string) string {
	if strings.HasPrefix(value, "/") {
		return "Z:" + strings.ReplaceAll(value, "/", `\`)
	}
	return value
}
