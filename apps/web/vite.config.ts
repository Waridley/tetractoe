import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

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
            options: { cacheName: "tetralattice-3d" },
          },
        ],
      },
      manifest: {
        name: "Tetralattice",
        short_name: "Tetralattice",
        description: "An asynchronous four-in-a-line strategy game.",
        theme_color: "#111827",
        background_color: "#f6f7f9",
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
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
});
