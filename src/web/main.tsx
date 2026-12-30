import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary, watchChunkErrors } from "./ErrorBoundary";
import "./styles.css";
import { applyLook } from "./theme";
import { startMemoSync } from "./memo-db";
import { startVaultSync } from "./vault-db";
import { startTaskSync } from "./task-db";
import { startVersionWatch } from "./version";
import { loadAbout } from "./identity";
import { startKeyboardWatch } from "./keyboard";

watchChunkErrors();
applyLook();
void loadAbout();
startVersionWatch();
startKeyboardWatch();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

if ("serviceWorker" in navigator) {
  addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js");
    // オフラインで開く画面を、先に読んでキャッシュに入れておく
    setTimeout(() => {
      void import("./Projects");
      void import("./MemoPage");
      void import("./Vault");
    }, 3000);
  });
}
startMemoSync();
startVaultSync();
startTaskSync();
