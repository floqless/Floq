import path from "node:path";
import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import type { Plugin } from "vite";

// Voice ("olá floq"): the VAD's audio worklet and its 2 MB Silero model are served from the app itself (an AudioWorklet
// module must satisfy script-src 'self'). The big runtimes (onnxruntime wasm, Vosk and Whisper models) are downloaded on
// first use and cached, never shipped in the installer.
const VAD_DIR = path.resolve(import.meta.dirname, "node_modules/@ricky0123/vad-web/dist");
const VAD_ASSETS = ["vad.worklet.bundle.min.js", "silero_vad_v5.onnx"];
const VAD_ORT_VERSION = (() => {
  for (const p of ["node_modules/@ricky0123/vad-web/node_modules/onnxruntime-web/package.json", "node_modules/onnxruntime-web/package.json"]) {
    try { return JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, p), "utf8")).version as string; } catch { /* next */ }
  }
  return "1.31.1";
})();
function voiceAssets(): Plugin {
  return {
    name: "floq-voice-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.startsWith("/voice/") ? req.url.slice(7).split("?")[0] : "";
        if (!VAD_ASSETS.includes(name)) return next();
        res.setHeader("Content-Type", name.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        fs.createReadStream(path.join(VAD_DIR, name)).pipe(res);
      });
    },
    generateBundle(_options, bundle) {
      // onnxruntime-web references its 27 MB wasm with new URL(); transformers.js loads it from jsDelivr (and caches it) instead,
      // and the VAD gets its own copy from the cache as bytes, so the emitted file would only bloat the installer.
      for (const key of Object.keys(bundle)) if (/ort-wasm-simd-threaded[^/]*\.wasm$/.test(key)) delete bundle[key];
      for (const name of VAD_ASSETS) this.emitFile({ type: "asset", fileName: `voice/${name}`, source: fs.readFileSync(path.join(VAD_DIR, name)) });
    },
  };
}


const host = process.env.TAURI_DEV_HOST;
// Keep CSS minification aligned with the native WebView. Chromium on Windows
// supports standard backdrop-filter; WebKit still needs its prefixed form.
const cssTarget = process.env.TAURI_ENV_PLATFORM === "windows" || (!process.env.TAURI_ENV_PLATFORM && process.platform === "win32")
  ? "chrome105"
  : "safari13";

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss(), voiceAssets()],
  define: { __VAD_ORT_VERSION__: JSON.stringify(VAD_ORT_VERSION) },

  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // Code the built-in WhatsApp integration shares between the runtime and its UI (formatting, phone numbers, chat types).
      "@whatsapp-shared": path.resolve(import.meta.dirname, "./runtime/src/plugins/whatsapp/shared"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  build: {
    cssTarget,
  },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**", "**/.tmp/**"],
    },
  },
}));
