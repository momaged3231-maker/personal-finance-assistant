import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.sahby.mobile",
  appName: "صحبي",
  webDir: "dist",
  server: {
    // Bundled local UI only — NEVER server.url in production (owner gate).
    androidScheme: "https",
    cleartext: false,
  },
  android: {
    backgroundColor: "#F6F1E7",
    allowMixedContent: false,
  },
};

export default config;
