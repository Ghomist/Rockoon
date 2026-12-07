import { useEffect, useState } from "react";
import { Image as ImageIcon, Loader2 } from "lucide-react";
import { convertFileSrc } from "@/platform/app";
import { join } from "@/platform/path";
import backend from "@/backend";
import { useAppStore } from "@/stores/app";
import { useT } from "@/i18n";
import { message } from "@/utils/ui/feedback";
import { importResources } from "@/services/resourceImport";
import ListViewPage from "./components/ListViewPage";
import ResourceToolbar from "./components/ResourceToolbar";
import { EmptyState } from "./components/ResourceRow";
import SkyboxPreview, { type SkyboxLevel } from "./components/SkyboxPreview";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";

const LEVEL_LETTERS = [
  "L",
  "E",
  "A",
  "F",
  "C",
  "H",
  "D",
  "G",
  "K",
  "B",
  "J",
  "I"
] as const;
const DIRECTIONS = ["Front", "Back", "Left", "Right", "Down", "Up"] as const;
type SkyDir = (typeof DIRECTIONS)[number];

type SkyboxFiles = { [K in SkyDir]?: string };

type BackendFile = { name: string; size: number };

function parseSkyboxFilename(
  filename: string
): { level: number; direction: string } | null {
  const match = filename.match(/^Sky_([A-Z]+)_([A-Za-z]+)\.bmp$/i);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const direction = match[2];
  const levelIndex = LEVEL_LETTERS.indexOf(
    letter as (typeof LEVEL_LETTERS)[number]
  );
  if (levelIndex === -1) return null;
  return { level: levelIndex + 1, direction };
}

function capitalizeFirst(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;
}

export default function ResourcesSkys() {
  const t = useT();
  const selectedInstanceData = useAppStore(s => s.selectedInstanceData);
  const appRefreshKey = useAppStore(s => s.refreshKey);
  const [loading, setLoading] = useState(true);
  const [skyboxLevels, setSkyboxLevels] = useState<SkyboxLevel[]>([]);
  const [skysPath, setSkysPath] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<SkyboxLevel | null>(null);
  const [refreshKey, setRefreshKey] = useState(Date.now());

  const loadSkyboxes = async (showMessage = false) => {
    if (!selectedInstanceData) return;
    const path = await join(selectedInstanceData.path, "Textures", "Sky");
    setSkysPath(path);
    try {
      const files = (await backend.list(path, ["bmp"])) as BackendFile[];
      const levelsMap = new Map<number, SkyboxFiles>();
      for (const file of files) {
        const parsed = parseSkyboxFilename(file.name);
        if (parsed) {
          if (!levelsMap.has(parsed.level)) levelsMap.set(parsed.level, {});
          const dir = capitalizeFirst(parsed.direction);
          if ((DIRECTIONS as readonly string[]).includes(dir)) {
            const entry = levelsMap.get(parsed.level);
            if (entry) (entry as Record<string, string>)[dir] = file.name;
          }
        }
      }
      const levels: SkyboxLevel[] = [];
      for (const letter of LEVEL_LETTERS) {
        const levelNum = LEVEL_LETTERS.indexOf(letter) + 1;
        const files = levelsMap.get(levelNum);
        if (files && Object.keys(files).length > 0) {
          levels.push({ level: levelNum, letter, files });
        }
      }
      setSkyboxLevels(levels);
      setRefreshKey(Date.now());
      if (showMessage) message.success(t("common.action.refreshSuccess"));
    } catch (error) {
      console.error("Failed to load skyboxes:", error);
      setSkyboxLevels([]);
    } finally {
      setLoading(false);
    }
  };

  const getImageUrl = (filename: string) => {
    if (!filename || !skysPath) return "";
    const fullPath = `${skysPath}/${filename}`;
    return convertFileSrc(fullPath, refreshKey);
  };

  const getThumbnailUrl = (level: SkyboxLevel) => {
    if (level.files.Down && skysPath) {
      const fullPath = `${skysPath}/${level.files.Down}`;
      return convertFileSrc(fullPath, refreshKey);
    }
    return "";
  };

  const onImport = () =>
    importResources({
      title: t("resources.name.sky"),
      native: [],
      targetDir: skysPath
    });

  const onOpenFolder = async () => {
    if (skysPath) await backend.openInExplorer(skysPath);
  };

  useEffect(() => {
    void loadSkyboxes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadSkyboxes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appRefreshKey]);

  return (
    <ListViewPage
      title={t(
        "skys.statistics",
        { cnt: skyboxLevels.length },
        skyboxLevels.length
      )}
      actions={
        <ResourceToolbar
          onImport={onImport}
          onRefresh={() => void loadSkyboxes(true)}
          onOpenFolder={onOpenFolder}
        />
      }
    >
      <div className="relative">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : skyboxLevels.length === 0 ? (
          <EmptyState icon={<ImageIcon />} title={t("skys.empty")} />
        ) : (
          <div className="stagger grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-3 p-4">
            {skyboxLevels.map(level => {
              const thumb = getThumbnailUrl(level);
              return (
                <button
                  key={level.level}
                  type="button"
                  className="group flex flex-col overflow-hidden rounded-xl border bg-card text-left shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-primary/40 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setSelectedLevel(level);
                    setShowPreview(true);
                  }}
                >
                  <div className="flex aspect-square w-full items-center justify-center overflow-hidden bg-muted">
                    {thumb && (
                      <img
                        src={thumb}
                        alt={`Level ${level.level}`}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <p className="text-sm font-medium">
                      {t("skys.levelName", { level: level.level })}
                    </p>
                    {level.files.Up && (
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                        {t("skys.fullView")}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={showPreview} onOpenChange={setShowPreview}>
        <DialogContent className="max-w-[60vw]">
          <DialogHeader>
            <DialogTitle>
              {t("skys.previewTitle", { level: selectedLevel?.level ?? 0 })}
            </DialogTitle>
          </DialogHeader>
          {selectedLevel && (
            <SkyboxPreview
              level={selectedLevel}
              skysPath={skysPath}
              getImageUrl={getImageUrl}
            />
          )}
        </DialogContent>
      </Dialog>
    </ListViewPage>
  );
}
