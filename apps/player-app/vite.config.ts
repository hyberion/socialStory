import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "favicon-32.png", "apple-touch-icon.png"],
      manifest: {
        name: "Fabulmea",
        short_name: "Fabulmea",
        description: "Getting ready, one calm step at a time.",
        display: "fullscreen",
        orientation: "any",
        background_color: "#f4f1ea",
        theme_color: "#f4f1ea",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          // Android crops home-screen icons to its own shape; this one has room around the card.
          { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // Cache the app shell so it opens in a waiting room with no signal.
        globPatterns: ["**/*.{js,css,html,svg,png,webp}"],
        // Stories: try the network first so a republished kit shows up,
        // and fall back to the last copy seen when there's no signal.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/kits"),
            handler: "NetworkFirst",
            options: {
              cacheName: "kits",
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 300 },
            },
          },
        ],
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  server: {
    port: 5174,
    strictPort: true,
    // Listen on all interfaces so a tablet on your network can open the player app.
    host: true,
    proxy: { "/api": "http://localhost:8787" },
  },
});
