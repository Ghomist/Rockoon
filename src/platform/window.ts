import {
  CenterWindow,
  GetStartupDeepLinks,
  WindowClose,
  WindowIsMaximized,
  WindowMinimize,
  WindowToggleMaximize,
  WindowUnminimize
} from "@/wailsjs/go/app/App";
import { EventsOn, OnFileDrop, OnFileDropOff } from "@/wailsjs/runtime/runtime";

export type AppWindowHandle = {
  isMaximized: () => Promise<boolean>;
  onResized: (cb: () => void | Promise<void>) => Promise<() => void>;
  minimize: () => Promise<void>;
  unminimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
};

const currentWindow: AppWindowHandle = {
  isMaximized: () => WindowIsMaximized(),
  onResized: async cb => {
    const handler = () => {
      void cb();
    };
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  },
  minimize: () => WindowMinimize(),
  unminimize: () => WindowUnminimize(),
  toggleMaximize: () => WindowToggleMaximize(),
  close: () => WindowClose()
};

export function getCurrentWindow(): AppWindowHandle {
  return currentWindow;
}

export async function centerWindow(): Promise<void> {
  await CenterWindow();
}

export function onFileDrop(cb: (paths: string[]) => void): () => void {
  OnFileDrop((_x, _y, paths) => {
    if (Array.isArray(paths) && paths.length > 0) {
      cb(paths);
    }
  }, false);
  return () => {
    OnFileDropOff();
  };
}

export async function getCurrentDeepLinks(): Promise<string[] | null> {
  const links = await GetStartupDeepLinks();
  return links && links.length > 0 ? links : null;
}

export function onOpenUrl(cb: (urls: string[]) => void): () => void {
  return EventsOn("deep-link:open-url", (urls: string[]) => {
    if (Array.isArray(urls) && urls.length > 0) {
      cb(urls);
    }
  });
}
