import { defineConfig, devices } from "@playwright/test";
import { fixtureRoot } from "./e2e/studio-fixture";

process.env.APS_STUDIO_ROOT = fixtureRoot;
process.env.APS_UI_READ_ONLY = "0";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  globalTeardown: "./e2e/studio-teardown.ts",
  use: {
    baseURL: "http://127.0.0.1:3107",
    ...devices["Desktop Chrome"],
    channel: "chrome",
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "node --import tsx e2e/prepare-studio.ts && npm start -- --port 3107",
    url: "http://127.0.0.1:3107",
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
