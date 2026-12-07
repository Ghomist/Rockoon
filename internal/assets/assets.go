package assets

import "embed"

//go:embed all:builtin-mods
var builtinModFS embed.FS

// BuiltinMod returns the embedded RockoonIO.bmodp bytes if it was built into
// internal/assets/builtin-mods/ before compiling Go; otherwise nil.
func BuiltinMod() []byte {
	data, err := builtinModFS.ReadFile("builtin-mods/RockoonIO.bmodp")
	if err != nil {
		return nil
	}
	return data
}

//go:embed vanilla/manifest.json
var VanillaManifestJSON []byte

//go:embed blender_py/probe.py
var BlenderProbePy string

//go:embed blender_py/configure.py
var BlenderConfigurePy string

//go:embed blender_py/open_map.py
var BlenderOpenMapPy string
