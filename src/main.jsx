import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";

// Registrar Service Worker para PWA offline
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then(() => navigator.serviceWorker.ready).then(reg => {
      const urls = performance.getEntriesByType("resource").map(r => r.name).filter(u => u.startsWith(location.origin));
      urls.push(location.href);
      (reg.active || navigator.serviceWorker.controller)?.postMessage({ tipo: "guardar", urls });
    }).catch(() => {});
  });
}

createRoot(document.getElementById("root")).render(
  <StrictMode><App /></StrictMode>
);
