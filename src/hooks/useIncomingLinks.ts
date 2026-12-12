import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  getCurrentDeepLinks,
  getCurrentWindow,
  onFileDrop,
  onOpenUrl
} from "@/platform/window";
import backend from "@/backend";
import { t } from "@/i18n";
import { startBundleImport } from "@/services/bundleImport";
import { playFromDeepLink } from "@/services/deepLinkPlay";
import { MAP_EDITOR_ROUTE, openBvmLink } from "@/services/mapEditor";
import { importDroppedFiles } from "@/services/dropImport";
import { installFromHubUrl } from "@/services/hubInstall";
import { message } from "@/utils/ui/feedback";

/**
 * 把窗口提到最前（还原 → 显示 → 抢焦点），失败不阻塞后续处理：
 * 单实例回调也会提一次，两边都做是怕浏览器拉起的时机太早、前端监听还没挂上。
 */
async function bringToFront() {
  try {
    await getCurrentWindow().unminimize();
    await backend.showWindow();
  } catch {
    /* window API not ready yet — continue */
  }
}

/**
 * 外部送进来的东西：拖进窗口的 .brp / .zip，以及 `rockoon://` 深链
 * （import = 下载站一键安装，bundle = 下载站地图合集一键安装，play = 制图器试玩，
 * bvm = 浏览器里的 BVM 交来的地图）。
 */
export function useIncomingLinks() {
  const navigate = useNavigate();
  // 深链处理里要切页面，但 useNavigate 每次切页都给新函数：放进 effect 依赖会让监听反复重挂、
  // 冷启动带进来的深链被重复处理，所以经 ref 取最新的
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // File drag-drop + rockoon:// deep-links.
  useEffect(() => {
    const handleUrl = async (raw: string) => {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "rockoon:") return;
        if (parsed.host === "bvm") {
          // 浏览器里的 BVM 交过来一张地图：在内嵌的制图器里打开，再按 action 保存 / 试玩
          await bringToFront();
          if (await openBvmLink(parsed.searchParams))
            navigateRef.current(MAP_EDITOR_ROUTE);
          return;
        }
        if (parsed.host === "play") {
          // 地图编辑器的「试玩」：地图已经写进当前实例的 ModLoader/Maps，直接启动
          await bringToFront();
          void playFromDeepLink(parsed.searchParams.get("map"));
          return;
        }
        if (parsed.host === "bundle") {
          // 下载站的地图合集：在 Maps 下建合集文件夹，地图逐个装进去（见 services/bundleImport）
          await bringToFront();
          const id = Number(parsed.searchParams.get("id"));
          if (Number.isInteger(id) && id > 0)
            void startBundleImport(
              id,
              parsed.searchParams.get("name") ?? undefined
            );
          else message.warning(t("brp.error.invalidFile"));
          return;
        }
        if (parsed.host === "import") {
          await bringToFront();
          const brpUrl = parsed.searchParams.get("url");
          if (brpUrl)
            void installFromHubUrl(
              brpUrl,
              parsed.searchParams.get("name") ?? undefined
            );
          else message.warning(t("brp.error.invalidFile"));
        }
      } catch {
        // ignore malformed URLs
      }
    };

    const unlistenDragDrop = onFileDrop(paths => {
      void importDroppedFiles(paths);
    });
    const unlistenDeepLink = onOpenUrl(urls => urls.forEach(handleUrl));
    void getCurrentDeepLinks().then(startup => {
      if (startup) startup.forEach(handleUrl);
    });

    return () => {
      unlistenDragDrop();
      unlistenDeepLink();
    };
  }, []);
}
