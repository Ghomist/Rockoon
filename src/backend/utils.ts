export const parseBallanceLaunchConfig = (
  rawConfig: RawLaunchConfig
): BallanceLaunchConfig => {
  // 缺了某一节（老版本新 Player 写的 Player.ini）时当成空的，别让选项页崩成空白
  const sec = (name: string) => rawConfig[name] ?? {};
  return {
    Window: {
      ClipCursor: sec("Window")["ClipCursor"] === "1",
      Borderless: sec("Window")["Borderless"] === "1",
      ChildWindowRendering: sec("Window")["ChildWindowRendering"] === "1",
      AlwaysHandleInput: sec("Window")["AlwaysHandleInput"] === "1",
      X: parseInt(sec("Window")["X"]),
      Y: parseInt(sec("Window")["Y"])
    },
    Graphics: {
      Width: parseInt(sec("Graphics")["Width"]),
      Height: parseInt(sec("Graphics")["Height"]),
      FullScreen: sec("Graphics")["FullScreen"] === "1",
      Driver: parseInt(sec("Graphics")["Driver"]),
      DisableDithering: sec("Graphics")["DisableDithering"] === "1",
      DisableSpecular: sec("Graphics")["DisableSpecular"] === "1",
      DisableMipmap: sec("Graphics")["DisableMipmap"] === "1",
      DisablePerspectiveCorrection:
        sec("Graphics")["DisablePerspectiveCorrection"] === "1",
      ForceLinearFog: sec("Graphics")["ForceLinearFog"] === "1",
      ForceSoftware: sec("Graphics")["ForceSoftware"] === "1",
      DisableFilter: sec("Graphics")["DisableFilter"] === "1",
      EnsureVertexShader: sec("Graphics")["EnsureVertexShader"] === "1",
      UseIndexBuffers: sec("Graphics")["UseIndexBuffers"] === "1",
      SortTransparentObjects: sec("Graphics")["SortTransparentObjects"] === "1",
      TextureCacheManagement: sec("Graphics")["TextureCacheManagement"] === "1",
      EnableDebugMode: sec("Graphics")["EnableDebugMode"] === "1",
      EnableScreenDump: sec("Graphics")["EnableScreenDump"] === "1",
      Antialias: parseInt(sec("Graphics")["Antialias"]),
      VertexCache: parseInt(sec("Graphics")["VertexCache"]),
      BitsPerPixel: parseInt(sec("Graphics")["BitsPerPixel"]),
      SpriteVideoFormat: sec("Graphics")["SpriteVideoFormat"],
      TextureVideoFormat: sec("Graphics")["TextureVideoFormat"]
    },
    Game: {
      Language: parseInt(sec("Game")["Language"]),
      UnlockFramerate: sec("Game")["UnlockFramerate"] === "1",
      ApplyHotfix: sec("Game")["ApplyHotfix"] === "1",
      UnlockWidescreen: sec("Game")["UnlockWidescreen"] === "1",
      UnlockHighResolution: sec("Game")["UnlockHighResolution"] === "1",
      SkipOpening: sec("Game")["SkipOpening"] === "1",
      Debug: sec("Game")["Debug"] === "1",
      Rookie: sec("Game")["Rookie"] === "1"
    },
    Startup: {
      LogMode: sec("Startup")["LogMode"] === "1",
      Verbose: sec("Startup")["Verbose"] === "1",
      ManualSetup: sec("Startup")["ManualSetup"] === "1"
    }
  };
};

export const dumpBallanceLaunchConfig = (
  config: BallanceLaunchConfig
): RawLaunchConfig => {
  const rawConfig: RawLaunchConfig = {};
  for (const [category, items] of Object.entries(config)) {
    rawConfig[category] = {};
    for (const [key, value] of Object.entries(items)) {
      if (typeof value === "boolean") {
        rawConfig[category][key] = value ? "1" : "0";
        continue;
      } else if (typeof value === "number") {
        // ini 里本来就没有这一项时 parseInt 得到 NaN：照旧不写，别把 "NaN" 写进 Player.ini
        if (Number.isFinite(value)) rawConfig[category][key] = value.toString();
        continue;
      } else if (typeof value === "string") {
        rawConfig[category][key] = value;
        continue;
      }
    }
  }
  return rawConfig;
};
