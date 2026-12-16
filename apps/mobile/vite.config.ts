import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Mobile web bundle (Gate 0): fully local assets for Capacitor.
// base "./" keeps asset paths relative inside the APK WebView origin.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
  },
});
