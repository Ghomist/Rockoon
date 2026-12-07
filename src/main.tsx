import "@/assets/styles.css";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { centerWindow } from "@/platform/window";
import { initStores } from "@/stores";
import { usePrefStore } from "@/stores/pref";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { switchLanguage, useI18nStore } from "@/i18n";
import { checkForUpdate } from "@/services/updater";
import { registerLoggers } from "@/utils/logger";
import { isMac } from "@/utils/platform";

registerLoggers();

document.addEventListener("contextmenu", e => e.preventDefault());

window.addEventListener("keydown", e => {
  if (e.ctrlKey && e.key.toLowerCase() === "t") {
    e.preventDefault();
    const cur = useI18nStore.getState().lang;
    switchLanguage(cur === "zh" ? "en" : "zh");
  }
});

const rootEl = document.getElementById("app");
if (!rootEl) throw new Error("#app not found");

const App = lazy(() => import("@/App"));

createRoot(rootEl).render(
  <MemoryRouter>
    <Suspense fallback={null}>
      <App />
    </Suspense>
  </MemoryRouter>
);

initStores().catch(e => console.error("initStores failed:", e));

if (usePrefStore.getState().centerWindow) {
  centerWindow().catch(() => {});
}

if (!isMac) {
  setTimeout(() => {
    const { selfUpdate, portableUpdate } = useCapabilitiesStore.getState();
    if (selfUpdate || portableUpdate) {
      void checkForUpdate({ silent: true });
    }
  }, 3000);
}

console.info("Rockoon UI initialized");
