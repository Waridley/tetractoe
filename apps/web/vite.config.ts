/// <reference types="node" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const apiProxyTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "install-prompt.js"],
      // The 3D renderer is a lazy chunk. Keep it out of the install-time
      // precache and cache it only after the player first opens 3D view.
      workbox: {
        globIgnores: ["**/assets/Board3D-*.js"],
        importScripts: ["push-sw.js"],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/Board3D-.*\.js$/,
            handler: "CacheFirst",
            options: { cacheName: "tetractoe-3d" },
          },
        ],
      },
      manifest: {
        name: "Tetractoe",
        short_name: "Tetractoe",
        description: "An asynchronous four-in-a-line strategy game.",
        theme_color: "#2b2d2f",
        background_color: "#2b2d2f",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  build: {
    // The 3D board is a large lazy chunk, loaded on demand with its own
    // loading indicator. It is deliberately not part of the initial download,
    // so the default 500 kB warning is not actionable here.
    chunkSizeWarningLimit: 600,
  },
  server: {
    proxy: {
      "/api": apiProxyTarget,
    },
  },
});
