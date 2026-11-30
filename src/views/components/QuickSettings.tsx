import { useEffect, useState, type ReactNode } from "react";
import { join } from "@tauri-apps/api/path";
import { Languages, Loader2, LockOpen, Monitor } from "lucide-react";
import backend from "@/backend";
import { useT } from "@/i18n";
import {
  LINGUIST_LANGUAGES,
  enableBLinguistFile,
  findBLinguist,
  installBLinguist,
  readLinguistState,
  writeLinguistState,
  type LinguistLanguage,
  type LinguistState
} from "@/services/blinguist";
import { useAppStore } from "@/stores/app";
import { usePrefStore } from "@/stores/pref";
import { message } from "@/utils/ui/feedback";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";

// In-place mutate + replace options ref so the store subscription persists.
const mutateOptions = (mutator: (opts: BallanceOptions) => void): void => {
  const cur = useAppStore.getState().selectedInstanceData;
  if (!cur) return;
  mutator(cur.options);
  useAppStore.setState({
    selectedInstanceData: { ...cur, options: { ...cur.options } }
  });
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 首页的快速设置：显示模式（新 Player）、解锁全部关卡、多语言 mod */
export default function QuickSettings({
  instance
}: {
  instance: InstanceData;
}) {
  const t = useT();
  return (
    <section className="flex flex-col gap-2">
      <p className="px-1 text-xs font-medium text-muted-foreground">
        {t("home.quick.title")}
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <DisplayModeTile instance={instance} />
        <UnlockLevelsTile instance={instance} />
        <LinguistTile instance={instance} />
      </div>
    </section>
  );
}

function Tile({
  icon,
  label,
  desc,
  children
}: {
  icon: ReactNode;
  label: string;
  desc: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-xs">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-5">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold">{label}</span>
        <span className="truncate text-xs text-muted-foreground">{desc}</span>
      </span>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** 全屏 / 窗口：写 Bin/Player.ini 的 Graphics.FullScreen，只有新 Player 会读 */
function DisplayModeTile({ instance }: { instance: InstanceData }) {
  const t = useT();
  const refreshKey = useAppStore(s => s.refreshKey);
  const newPlayer = instance.playerType === "new";
  const [fullScreen, setFullScreen] = useState<boolean>();

  useEffect(() => {
    if (!newPlayer) return;
    let cancelled = false;
    void join(instance.path, "Bin", "Player.ini")
      .then(path => backend.readLaunchConfig(path))
      .then(cfg => !cancelled && setFullScreen(cfg.Graphics.FullScreen))
      .catch(() => !cancelled && setFullScreen(undefined));
    return () => {
      cancelled = true;
    };
  }, [instance.path, newPlayer, refreshKey]);

  const onChange = async (value: string) => {
    if (!value) return; // 再点一次已选中的项：ToggleGroup 会给空值，忽略
    const next = value === "fullscreen";
    try {
      const path = await join(instance.path, "Bin", "Player.ini");
      // 现读现写：设置页可能刚改过别的项
      const cfg = await backend.readLaunchConfig(path);
      cfg.Graphics.FullScreen = next;
      await backend.saveLaunchConfig(path, cfg);
      setFullScreen(next);
      message.success(
        t(
          next
            ? "home.quick.display.savedFullscreen"
            : "home.quick.display.savedWindowed"
        )
      );
    } catch (e) {
      message.error(t("home.quick.saveFailed", { error: errorText(e) }));
    }
  };

  return (
    <Tile
      icon={<Monitor />}
      label={t("home.quick.display.label")}
      desc={
        newPlayer
          ? t("home.quick.display.desc")
          : t("home.quick.display.needNewPlayer")
      }
    >
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        disabled={!newPlayer || fullScreen === undefined}
        value={
          fullScreen === undefined ? "" : fullScreen ? "fullscreen" : "windowed"
        }
        onValueChange={v => void onChange(v)}
      >
        <ToggleGroupItem value="fullscreen" className="px-2.5">
          {t("home.quick.display.fullscreen")}
        </ToggleGroupItem>
        <ToggleGroupItem value="windowed" className="px-2.5">
          {t("home.quick.display.windowed")}
        </ToggleGroupItem>
      </ToggleGroup>
    </Tile>
  );
}

/** 解锁全部关卡：改 options.levelLock，stores/index.ts 的订阅会写回 Database.tdb */
function UnlockLevelsTile({ instance }: { instance: InstanceData }) {
  const t = useT();
  const levelLock = instance.options.levelLock;
  const unlocked = levelLock.filter(Boolean).length;
  const allUnlocked = levelLock.length > 0 && levelLock.every(Boolean);

  const onUnlockAll = () => {
    mutateOptions(opts => {
      opts.levelLock.fill(true);
    });
    message.success(t("gameData.message.unlockAllSuccess"));
  };

  return (
    <Tile
      icon={<LockOpen />}
      label={t("home.quick.unlock.label")}
      desc={t("home.quick.unlock.desc", {
        count: unlocked,
        total: levelLock.length
      })}
    >
      <Button
        size="sm"
        variant="outline"
        disabled={allUnlocked}
        onClick={onUnlockAll}
      >
        {allUnlocked
          ? t("home.quick.unlock.done")
          : t("home.quick.unlock.action")}
      </Button>
    </Tile>
  );
}

type LinguistInfo = {
  file: { name: string; disabled: boolean } | null;
  state: LinguistState;
};

/** 多语言 mod（BLinguist）：没装就一键从下载站装，装了就选语言 / 不启用 */
function LinguistTile({ instance }: { instance: InstanceData }) {
  const t = useT();
  const refreshKey = useAppStore(s => s.refreshKey);
  const running = useAppStore(s => !!s.runningInstancePid);
  const language = usePrefStore(s => s.language);
  const [info, setInfo] = useState<LinguistInfo>();
  const [busy, setBusy] = useState(false);
  const noLoader = instance.modLoaderType === "none";

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const file = await findBLinguist(instance.path);
      const state = file ? await readLinguistState(instance.path) : "off";
      if (!cancelled) setInfo({ file, state });
    })();
    return () => {
      cancelled = true;
    };
  }, [instance.path, refreshKey]);

  const onInstall = async () => {
    setBusy(true);
    try {
      if (await installBLinguist(instance.path, language)) {
        // 安装流程里已经 triggerRefresh 过一次，那时配置还没写；写完再刷一次
        useAppStore.getState().triggerRefresh();
      }
    } catch (e) {
      message.error(t("home.quick.saveFailed", { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };

  const onSelect = async (value: string) => {
    if (!info?.file) return;
    const state = value as "off" | LinguistLanguage;
    setBusy(true);
    try {
      await writeLinguistState(instance.path, state);
      // mod 文件被禁用了：选了语言却不加载，用户会以为没生效
      if (state !== "off" && info.file.disabled) {
        await enableBLinguistFile(instance.path, info.file.name);
        useAppStore.getState().triggerRefresh();
      }
      setInfo({ ...info, state });
      message.success(t("home.quick.linguist.saved"));
    } catch (e) {
      message.error(t("home.quick.saveFailed", { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };

  const desc = noLoader
    ? t("home.quick.linguist.needLoader")
    : !info
      ? "…"
      : !info.file
        ? t("home.quick.linguist.notInstalled")
        : running
          ? t("home.quick.linguist.running")
          : t("home.quick.linguist.desc");

  const custom =
    info && !["off", ...LINGUIST_LANGUAGES].includes(info.state)
      ? info.state
      : undefined;

  return (
    <Tile
      icon={<Languages />}
      label={t("home.quick.linguist.label")}
      desc={desc}
    >
      {!info?.file ? (
        <Button
          size="sm"
          variant="outline"
          disabled={noLoader || !info || busy}
          onClick={() => void onInstall()}
        >
          {busy && <Loader2 className="animate-spin" />}
          {busy
            ? t("home.quick.linguist.installing")
            : t("home.quick.linguist.install")}
        </Button>
      ) : (
        <Select
          value={info.state}
          disabled={busy || running}
          onValueChange={v => void onSelect(v)}
        >
          <SelectTrigger size="sm" className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">{t("home.quick.linguist.off")}</SelectItem>
            <SelectItem value="Chinese">
              {t("home.quick.linguist.Chinese")}
            </SelectItem>
            <SelectItem value="English">
              {t("home.quick.linguist.English")}
            </SelectItem>
            {custom && (
              <SelectItem value={custom} disabled>
                {custom}
              </SelectItem>
            )}
          </SelectContent>
        </Select>
      )}
    </Tile>
  );
}
