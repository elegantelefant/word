// ABOUTME: Vite config for Office Add-in with HTTPS dev server.
// ABOUTME: Uses React plugin + Tailwind, resolves @ paths, serves over HTTPS for Office.js.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "fs";
import { resolve } from "path";

const devCerts = () => {
  try {
    return {
      key: readFileSync(resolve(process.env.HOME!, ".office-addin-dev-certs", "localhost.key")),
      cert: readFileSync(resolve(process.env.HOME!, ".office-addin-dev-certs", "localhost.crt")),
    };
  } catch {
    console.warn("No dev certs found. Run `pnpm certs` first.");
    return undefined;
  }
};

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf-8"));

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  build: {
    rollupOptions: {
      // The Word task pane and the Teams personal tab: one build, two pages.
      input: {
        main: resolve(__dirname, "index.html"),
        teams: resolve(__dirname, "teams.html"),
      },
    },
  },
  server: {
    // Word needs HTTPS; the e2e browser does not, so it runs without the dev certs (#62).
    https: process.env.DEV_SERVER_HTTP ? undefined : devCerts(),
    port: 3000,
    headers: {
      "Access-Control-Allow-Origin": "*",
    },
  },
});
