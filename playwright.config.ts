import path from "node:path";
import { defineConfig } from "@playwright/test";

const relayPort = 3100;
const webPort = 5174;
const previewPort = 4173;
const relayUrl = `http://127.0.0.1:${relayPort}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const databasePath = path.resolve("apps/server/data/e2e.db");

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  // Every test opens its own browser context and identity, so the suite can
  // run concurrently against the shared relay. Keeping this on cuts the
  // feedback loop from minutes to roughly the slowest single test.
  fullyParallel: true,
  // The relay and dev servers are shared, and several specs open more than one
  // browser. Four workers stays fast while avoiding timing flakes under load.
  workers: 4,
  use: {
    baseURL: webUrl,
    trace: "on-first-retry",
  },
  webServer: [
    {
      // The suite creates many identities from one address. Keep the automatic
      // alert heuristics from changing proof-of-work difficulty mid-test.
      command: `PORT=${relayPort} DB_PATH="${databasePath}" POW_HEX_NEW_PAIR_COLD=1 POW_HEX_NEW_PAIR_ESTABLISHED=1 POW_HEX_STALE_PAIR=1 ALERT_AUTH_PUBKEYS_PER_IP=1000 npm --workspace apps/server run dev`,
      url: `${relayUrl}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `API_PROXY_TARGET=${relayUrl} npm --workspace apps/web run dev -- --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: webUrl,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // Vite preview falls back to the dev server proxy configuration, so it
      // needs the isolated relay target too instead of the default port 3000.
      command: `API_PROXY_TARGET=${relayUrl} npm --workspace apps/web run preview -- --host 127.0.0.1 --port ${previewPort} --strictPort`,
      url: `http://127.0.0.1:${previewPort}/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
