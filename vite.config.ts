import { defineConfig } from "vite";

export default defineConfig({
  root: "page",
  // Relative paths, so the page works from any folder of any site.
  base: "./",
  build: { outDir: "../dist", emptyOutDir: true, modulePreload: false, target: "es2023" },
});
