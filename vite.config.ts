/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Unique per project; must match devUrl in src-tauri/tauri.conf.json.
const DEV_PORT = 5487;
const appSource = normalizePath(fileURLToPath(new URL("./src", import.meta.url))) + "/";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: DEV_PORT,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "safari15",
    rollupOptions: {
      onwarn(warning, report) {
        if (warning.code === "CIRCULAR_DEPENDENCY" && warning.ids?.every((id) => id.startsWith(appSource))) {
          throw new Error(warning.message);
        }
        report(warning);
      },
    },
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
