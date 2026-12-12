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
  // Slow CI runners need more headroom than a local machine, especially for
  // tests that wait for polling or several browser contexts to sync.
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  // Every test opens its own browser context and identity, so the suite can
  // run concurrently against the shared relay. Keeping this on cuts the
  // feedback loop from minutes to roughly the slowest single test.
  fullyParallel: true,
  // The relay and dev servers are shared, and several specs open more than one
  // browser. Fewer workers on CI reduce contention between browsers, the relay,
  // and the dev servers; local runs stay fast with four.
  workers: process.env.CI ? 2 : 4,
  // A retry catches transient browser or runner stalls without hiding a
  // reproducible failure. Traces are captured on the first retry.
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: webUrl,
    trace: "on-first-retry",
  },
  webServer: [
    {
      // The suite creates many identities from one address. Keep the automatic
      // alert heuristics from changing proof-of-work difficulty mid-test, and
      // raise the per-IP auth limit so parallel browsers are not throttled.
      command: `PORT=${relayPort} DB_PATH="${databasePath}" POW_HEX_NEW_PAIR_COLD=1 POW_HEX_NEW_PAIR_ESTABLISHED=1 POW_HEX_STALE_PAIR=1 ALERT_AUTH_PUBKEYS_PER_IP=1000 AUTH_RATE_LIMIT_PER_MINUTE=10000 npm --workspace apps/server run dev`,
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
