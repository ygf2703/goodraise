import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig, normalizePath } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: fileURLToPath(new URL("./apps/web", import.meta.url)),
  plugins: [react()],
  server: {
    fs: {
      strict: true,
      allow: [normalizePath(resolve(fileURLToPath(new URL("./", import.meta.url))))],
      deny: ["**/work/private/**", "**/*.local.json", "**/.env", "**/.env.*"],
    },
  },
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
    manifest: true,
    target: "es2022",
    sourcemap: false,
  },
});
