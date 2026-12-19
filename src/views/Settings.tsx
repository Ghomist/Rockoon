import { useEffect, useState } from "react";
import {
  Bug,
  FolderCog,
  Gamepad2,
  GlassWater,
  Palette,
  Settings2,
  Wifi
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { getVersion } from "@/platform/app";
import backend from "@/backend";
import { usePrefStore } from "@/stores/pref";
import { checkForUpdate } from "@/services/updater";
import PatchOptionsDialog from "@/components/PatchOptionsDialog";
import ProxyDialog from "@/components/ProxyDialog";
import { HUB_ORIGINS } from "@/services/hub";
import { changeInstanceFolder, useVanillaInstall } from "@/services/game";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { useT } from "@/i18n";
import { dialog, message } from "@/utils/ui/feedback";
import { isMac } from "@/utils/platform";
import WineSettings from "@/views/components/WineSettings";
import FormSection from "@/views/components/FormSection";
import PageHeader from "@/views/components/PageHeader";
import SectionedPage, { PageSection } from "@/views/components/SectionedPage";
import type { NavItem } from "@/views/components/SettingsNav";
import AccentPicker from "@/views/components/AccentPicker";
import NFormWrapper, {
  type Field,
  type Schema,
  type SchemaItem
} from "@/views/components/NFormWrapper";

// Subscribe to all pref fields touched here so NFormWrapper's controlled
// inputs (which read via field.get()) re-render after field.set().
function usePrefFields() {
  return {
    instancePath: usePrefStore(s => s.instancePath),
    language: usePrefStore(s => s.language),
    theme: usePrefStore(s => s.theme),
    backgroundType: usePrefStore(s => s.backgroundType),
    centerWindow: usePrefStore(s => s.centerWindow),
    hideWinWhenLaunch: usePrefStore(s => s.hideWinWhenLaunch),
    showWelcome: usePrefStore(s => s.showWelcome),
    mapOnlyMode: usePrefStore(s => s.mapOnlyMode),
    levelSlot: usePrefStore(s => s.levelSlot),
    ingameMotd: usePrefStore(s => s.ingameMotd),
    ingameMotdContent: usePrefStore(s => s.ingameMotdContent),
    downloadProxyMode: usePrefStore(s => s.downloadProxyMode),
    downloadProxy: usePrefStore(s => s.downloadProxy),
    downloadOriginMode: usePrefStore(s => s.downloadOriginMode)
  };
}

/** 直选单关时的注意事项：这几关有特殊表现，拿它们当占位会跟着带进自制地图 */
const LEVEL_SLOT_NOTES: Record<number, string> = {
  1: "settings.levelNote1",
  12: "settings.levelNote12",
  13: "settings.levelNote13"
};

type PrefFields = ReturnType<typeof usePrefFields>;

const prefField = <K extends keyof PrefFields>(
  pref: PrefFields,
  key: K
): Field => ({
  get: () => pref[key],
  set: v => usePrefStore.setState({ [key]: v } as any)
});

export default function Settings() {
  const t = useT();
  const pref = usePrefFields();
  const [appVersion, setAppVersion] = useState("");
  const [proxyOpen, setProxyOpen] = useState(false);

  // 下载走哪条出口（只显示，改在 ProxyDialog 里）
  const proxySummary =
    pref.downloadProxyMode === "custom"
      ? pref.downloadProxy.trim()
        ? t("settings.network.summaryCustom", {
            proxy: pref.downloadProxy.trim()
          })
        : t("settings.network.summaryCustomEmpty")
      : pref.downloadProxyMode === "direct"
        ? t("settings.network.summaryDirect")
        : t("settings.network.summarySystem");

  useEffect(() => {
    getVersion().then(setAppVersion);
  }, []);

  const onCheckUpdate = async () => {
    const msg = message.loading(t("settings.checkingUpdate"), { duration: 0 });
    await checkForUpdate();
    msg.destroy();
  };

  const onReload = () => location.reload();

  // 换目录时不只支持「选已有目录」，也支持直接装一份干净的原版游戏
  const { start: installGame, optionsDialog: gameOptions } =
    useVanillaInstall();

  /** 能不能升级：安装版靠更新插件（selfUpdate），单文件版靠换自己的 exe（portableUpdate） */
  const selfUpdate = useCapabilitiesStore(s => s.selfUpdate);
  const portableUpdate = useCapabilitiesStore(s => s.portableUpdate);
  const canUpdate = selfUpdate || portableUpdate;
  const instanceSchema: (Schema & SchemaItem)[] = [
    {
      type: "button",
      label: t("settings.instance.change"),
      onClick: () => void changeInstanceFolder()
    },
    {
      type: "button",
      label: t("settings.instance.installGame"),
      tip: t("settings.instance.installGameTip"),
      onClick: () => void installGame()
    }
  ];

  const basicSchema: (Schema & SchemaItem)[] = [
    // 能不能升级：安装版有更新源，单文件版自己换 exe；都没有就不显示
    ...(canUpdate
      ? [
          {
            type: "button" as const,
            label: t("settings.checkUpdate"),
            tip: t("settings.update") + appVersion,
            onClick: onCheckUpdate
          }
        ]
      : []),
    {
      type: "select",
      label: "语言 / Language",
      field: prefField(pref, "language"),
      options: [
        { value: "en", label: "English" },
        { value: "zh", label: "简体中文" }
      ]
    },
    {
      type: "select",
      label: t("settings.theme.title"),
      field: prefField(pref, "theme"),
      options: [
        { value: "auto", label: t("settings.theme.auto") },
        { value: "light", label: t("settings.theme.light") },
        { value: "dark", label: t("settings.theme.dark") }
      ]
    },
    {
      type: "custom",
      label: t("settings.accent.title"),
      render: () => <AccentPicker />
    },
    {
      type: "select",
      label: t("settings.background.title"),
      tip: t("settings.background.tip"),
      field: prefField(pref, "backgroundType"),
      options: (
        [
          "isometric",
          "balls",
          "aurora",
          "hexagon",
          "grid",
          "particles",
          "meteors",
          "none"
        ] as const
      ).map(value => ({ value, label: t(`settings.background.${value}`) }))
    },
    {
      type: "switch",
      label: t("settings.centerWindow"),
      field: prefField(pref, "centerWindow")
    },
    {
      type: "switch",
      label: t("settings.hideWinWhenLaunch"),
      field: prefField(pref, "hideWinWhenLaunch")
    },
    {
      type: "switch",
      label: t("settings.showWelcome"),
      field: prefField(pref, "showWelcome")
    }
  ];

  const ingameSchema: (Schema & SchemaItem)[] = [
    {
      type: "switch",
      label: t("settings.mapOnlyMode"),
      tip: t("settings.mapOnlyModeTip"),
      field: prefField(pref, "mapOnlyMode")
    },
    {
      type: "select",
      label: t("settings.levelSlot"),
      tip: t("settings.levelSlotTip"),
      field: prefField(pref, "levelSlot"),
      options: [
        { value: 0, label: t("settings.levelSlotRandom") },
        ...Array.from({ length: 13 }, (_, i) => {
          const n = i + 1;
          const noteKey = LEVEL_SLOT_NOTES[n];
          return {
            value: n,
            label: noteKey
              ? t("settings.levelSlotNWithNote", { n, note: t(noteKey) })
              : t("settings.levelSlotN", { n })
          };
        })
      ]
    },
    {
      type: "switch",
      label: t("settings.ingameMotd"),
      field: prefField(pref, "ingameMotd")
    },
    {
      type: "input",
      label: t("settings.ingameMotdContent"),
      field: prefField(pref, "ingameMotdContent")
    }
  ];

  const debugSchema: (Schema & SchemaItem)[] = [
    {
      type: "button",
      label: t("settings.openConfigDir"),
      onClick: async () => {
        const dir = await backend.config.getDir();
        await backend.openInExplorer(dir);
      }
    },
    {
      type: "button",
      label: t("common.action.openDevtools"),
      onClick: () => backend.openDevtools()
    },
    {
      type: "button",
      label: t("settings.clearStorage.button"),
      onClick: () => {
        dialog.error({
          title: t("common.message.warning"),
          content: t("settings.clearStorage.title"),
          positiveText: t("common.dialog.confirm"),
          negativeText: t("common.dialog.cancel"),
          onPositiveClick: async () => {
            await usePrefStore.getState().restore();
            onReload();
          }
        });
      }
    }
  ];

  // 网络出口：代理是弹窗（按钮上直接写当前模式），下载站域名是普通下拉
  const networkSchema: (Schema & SchemaItem)[] = [
    {
      type: "custom",
      label: t("settings.network.proxy"),
      tip: t("settings.network.proxyTip"),
      render: () => (
        <Button variant="outline" size="sm" onClick={() => setProxyOpen(true)}>
          {proxySummary}
        </Button>
      )
    },
    {
      type: "select",
      label: t("settings.network.origin"),
      tip: t("settings.network.originHint"),
      field: prefField(pref, "downloadOriginMode"),
      options: [
        {
          value: "primary",
          label: t("settings.network.originPrimary", {
            host: new URL(HUB_ORIGINS.primary).host
          })
        },
        {
          value: "mirror",
          label: t("settings.network.originMirror", {
            host: new URL(HUB_ORIGINS.mirror).host
          })
        }
      ]
    }
  ];

  const nav: NavItem[] = [
    { id: "instance", label: t("settings.instance.title"), icon: FolderCog },
    ...(isMac
      ? [{ id: "wine", label: t("wine.title"), icon: GlassWater }]
      : []),
    { id: "basic", label: t("settings.basic"), icon: Palette },
    { id: "ingame", label: t("settings.ingame"), icon: Gamepad2 },
    { id: "network", label: t("settings.network.title"), icon: Wifi },
    { id: "debug", label: t("settings.debug"), icon: Bug }
  ];

  return (
    <SectionedPage
      nav={nav}
      maxWidth="max-w-3xl"
      header={
        <PageHeader
          icon={Settings2}
          title={t("menu.settings")}
          subtitle={appVersion ? `Rockoon v${appVersion}` : undefined}
        />
      }
    >
      <PatchOptionsDialog {...gameOptions} />
      <ProxyDialog open={proxyOpen} onOpenChange={setProxyOpen} />

      <PageSection id="instance">
        <FormSection
          icon={FolderCog}
          title={t("settings.instance.title")}
          description={pref.instancePath || t("common.none")}
        >
          <NFormWrapper schema={instanceSchema} />
        </FormSection>
      </PageSection>

      {/* macOS：游戏跑在 Wine 里，这里管理 Wine 运行时与前缀 */}
      {isMac && (
        <PageSection id="wine">
          <FormSection icon={GlassWater} title={t("wine.title")}>
            <WineSettings />
          </FormSection>
        </PageSection>
      )}

      <PageSection id="basic">
        <FormSection icon={Palette} title={t("settings.basic")}>
          <NFormWrapper schema={basicSchema} />
        </FormSection>
      </PageSection>

      <PageSection id="ingame">
        <FormSection icon={Gamepad2} title={t("settings.ingame")}>
          <NFormWrapper schema={ingameSchema} />
        </FormSection>
      </PageSection>

      {/* 下载走哪条网络出口：代理在弹窗里改，按钮上直接写当前模式 */}
      <PageSection id="network">
        <FormSection icon={Wifi} title={t("settings.network.title")}>
          <NFormWrapper schema={networkSchema} />
        </FormSection>
      </PageSection>

      <PageSection id="debug">
        <FormSection icon={Bug} title={t("settings.debug")}>
          <NFormWrapper schema={debugSchema} />
        </FormSection>
      </PageSection>
    </SectionedPage>
  );
}
