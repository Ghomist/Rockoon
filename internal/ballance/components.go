package ballance

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"unicode/utf16"
)

type PlayerInfo struct {
	NewPlayer     bool    `json:"newPlayer"`
	RenderOptions bool    `json:"renderOptions"`
	Version       *string `json:"version"`
}

type LoaderInfo struct {
	Version *string `json:"version"`
	Enabled bool    `json:"enabled"`
}

type GameComponents struct {
	Player PlayerInfo  `json:"player"`
	BML    *LoaderInfo `json:"bml"`
	BMLP   *LoaderInfo `json:"bmlp"`
}

func DetectComponents(root string) GameComponents {
	return GameComponents{
		Player: detectPlayer(filepath.Join(root, "Bin", "Player.exe")),
		BML:    detectLoader(root, "BML.dll", formatBmlVersion),
		BMLP: detectLoader(root, "BMLPlus.dll", func(v [4]uint16) string {
			return fmt.Sprintf("%d.%d.%d", v[0], v[1], v[2])
		}),
	}
}

func utf16LEBytes(s string) []byte {
	enc := utf16.Encode([]rune(s))
	out := make([]byte, len(enc)*2)
	for i, c := range enc {
		binary.LittleEndian.PutUint16(out[i*2:], c)
	}
	return out
}

func detectPlayer(exe string) PlayerInfo {
	data, err := os.ReadFile(exe)
	if err != nil {
		return PlayerInfo{}
	}
	hasText := func(s string) bool {
		return bytes.Contains(data, []byte(s)) || bytes.Contains(data, utf16LEBytes(s))
	}
	newPlayer := bytes.Contains(data, utf16LEBytes("Kakuty")) || hasText("Player.ini")
	var ver *string
	if newPlayer {
		if v, ok := FixedVersion(data); ok {
			s := fmt.Sprintf("%d.%d.%d", v[0], v[1], v[2])
			ver = &s
		}
	}
	return PlayerInfo{
		NewPlayer:     newPlayer,
		RenderOptions: newPlayer && hasText("DisableDithering"),
		Version:       ver,
	}
}

func formatBmlVersion(v [4]uint16) string {
	patch := v[2]
	if patch == 0 {
		patch = v[3]
	}
	if v[0] == 0 && v[1] == 3 && patch == 30 {
		patch = 31
	}
	return fmt.Sprintf("%d.%d.%d", v[0], v[1], patch)
}

func detectLoader(root, dll string, formatFn func([4]uint16) string) *LoaderInfo {
	mlInfo, err := os.Stat(filepath.Join(root, "ModLoader"))
	if err != nil || !mlInfo.IsDir() {
		return nil
	}
	dir := filepath.Join(root, "BuildingBlocks")
	enabledPath := filepath.Join(dir, dll)
	disabledPath := filepath.Join(dir, dll+".disable")

	var target string
	var enabled bool
	if st, err := os.Stat(enabledPath); err == nil && !st.IsDir() {
		target = enabledPath
		enabled = true
	} else if st, err := os.Stat(disabledPath); err == nil && !st.IsDir() {
		target = disabledPath
		enabled = false
	} else {
		return nil
	}

	var ver *string
	if data, err := os.ReadFile(target); err == nil {
		if v, ok := FixedVersion(data); ok {
			s := formatFn(v)
			ver = &s
		}
	}
	return &LoaderInfo{Version: ver, Enabled: enabled}
}

// FixedVersion reads VS_FIXEDFILEINFO file version from raw PE bytes.
func FixedVersion(data []byte) ([4]uint16, bool) {
	sig := []byte{0xBD, 0x04, 0xEF, 0xFE}
	strucVer := []byte{0x00, 0x00, 0x01, 0x00}
	start := 0
	for start < len(data) {
		idx := bytes.Index(data[start:], sig)
		if idx == -1 {
			return [4]uint16{}, false
		}
		pos := start + idx
		if pos+16 <= len(data) && bytes.Equal(data[pos+4:pos+8], strucVer) {
			ms := binary.LittleEndian.Uint32(data[pos+8 : pos+12])
			ls := binary.LittleEndian.Uint32(data[pos+12 : pos+16])
			return [4]uint16{uint16(ms >> 16), uint16(ms), uint16(ls >> 16), uint16(ls)}, true
		}
		start = pos + 1
	}
	return [4]uint16{}, false
}
