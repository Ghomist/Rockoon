package ballance

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"os"
	"path/filepath"
)

// Patch for Virtools 2.1 Managers/Dx5InputManager.dll key-repeat bug when system uptime mod 49.7d > 24.8d.
// On macOS (which rarely reboots) Wine's GetTickCount reflects uptime including sleep, causing constant
// key-repeat flooding when typing player names. We mask GetTickCount and stored timestamps to 31 bits
// using relative calls into existing NOP caves between functions. Only exact original SHA-256 is patched.

const (
	dx5OriginalSHA256 = "0317d13fb29af13ffd0aed98b1e34f3a24691b973f4ade2a48968f1d684d82a7"
	dx5PatchedSHA256  = "52def7e70f239d2d17edc2925441f25410749dc0269568e2a761a7a14f1d2fc1"
)

type bytePatch struct {
	offset int
	old    []byte
	new    []byte
}

var dx5Patches = []bytePatch{
	// mov [esi+eax*4+0x132c], edi  ->  call cave_edi
	{
		offset: 0x1d02,
		old:    []byte{0x89, 0xbc, 0x86, 0x2c, 0x13, 0x00, 0x00},
		new:    []byte{0xe8, 0x6a, 0x01, 0x00, 0x00, 0x90, 0x90},
	},
	// mov ecx, [esi+0x2738] after GetTickCount  ->  call cave_eax (site 1)
	{
		offset: 0x1d4a,
		old:    []byte{0x8b, 0x8e, 0x38, 0x27, 0x00, 0x00},
		new:    []byte{0xe8, 0xd4, 0x00, 0x00, 0x00, 0x90},
	},
	// mov ecx, [esi+0x2738] after GetTickCount  ->  call cave_eax (site 2)
	{
		offset: 0x1d6c,
		old:    []byte{0x8b, 0x8e, 0x38, 0x27, 0x00, 0x00},
		new:    []byte{0xe8, 0xb2, 0x00, 0x00, 0x00, 0x90},
	},
	// cave_eax: and eax, 0x7fffffff; mov ecx, [esi+0x2738]; ret
	{
		offset: 0x1e23,
		old:    bytes.Repeat([]byte{0x90}, 12),
		new:    []byte{0x25, 0xff, 0xff, 0xff, 0x7f, 0x8b, 0x8e, 0x38, 0x27, 0x00, 0x00, 0xc3},
	},
	// cave_edi: and edi, 0x7fffffff; mov [esi+eax*4+0x132c], edi; ret
	{
		offset: 0x1e71,
		old:    bytes.Repeat([]byte{0x90}, 14),
		new:    []byte{0x81, 0xe7, 0xff, 0xff, 0xff, 0x7f, 0x89, 0xbc, 0x86, 0x2c, 0x13, 0x00, 0x00, 0xc3},
	},
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func applyDx5Patches(data []byte) bool {
	for _, p := range dx5Patches {
		if p.offset+len(p.old) > len(data) {
			return false
		}
		if !bytes.Equal(data[p.offset:p.offset+len(p.old)], p.old) {
			return false
		}
	}
	for _, p := range dx5Patches {
		copy(data[p.offset:p.offset+len(p.new)], p.new)
	}
	return true
}

// FixInputManager patches the stock Managers/Dx5InputManager.dll inside game root.
// Returns true if patched; returns (false, nil) if missing, already patched, or non-stock.
func FixInputManager(root string) (bool, error) {
	dll := filepath.Join(root, "Managers", "Dx5InputManager.dll")
	data, err := os.ReadFile(dll)
	if err != nil {
		return false, nil
	}
	if sha256Hex(data) != dx5OriginalSHA256 {
		return false, nil
	}
	patched := append([]byte(nil), data...)
	if !applyDx5Patches(patched) || sha256Hex(patched) != dx5PatchedSHA256 {
		return false, nil
	}
	backup := dll + ".orig"
	if _, err := os.Stat(backup); os.IsNotExist(err) {
		if err := os.WriteFile(backup, data, 0o644); err != nil {
			return false, err
		}
	}
	if err := os.WriteFile(dll, patched, 0o644); err != nil {
		return false, err
	}
	log.Printf("[INFO] Patched key repeat in %s", dll)
	return true, nil
}
