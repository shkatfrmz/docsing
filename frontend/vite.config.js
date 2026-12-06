import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: [".monkeycode-ai.live"],
    proxy: {
      "/api": {
        // Set API_PORT when the backend runs on another port.
        target: `http://127.0.0.1:${process.env.API_PORT || 3001}`,
        changeOrigin: true,
        // Pass the visitor's address on, so the audit trail records it.
        xfwd: true,
      },
    },
  },
  preview: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: [".monkeycode-ai.live"],
  },
});
