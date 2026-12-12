import "@/assets/styles.css";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { initStores } from "@/stores";
import { useCapabilitiesStore } from "@/stores/capabilities";
import { switchLanguage, useI18nStore } from "@/i18n";
import { checkForUpdate } from "@/services/updater";
import { registerLoggers } from "@/utils/logger";
import ErrorBoundary from "@/components/ErrorBoundary";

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
  <ErrorBoundary fullscreen>
    <MemoryRouter>
      <Suspense fallback={null}>
        <App />
      </Suspense>
    </MemoryRouter>
  </ErrorBoundary>
);

initStores().catch(e => console.error("initStores failed:", e));

setTimeout(() => {
  const { selfUpdate, portableUpdate } = useCapabilitiesStore.getState();
  if (selfUpdate || portableUpdate) {
    void checkForUpdate({ silent: true });
  }
}, 3000);

console.info("Rockoon UI initialized");
