import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:5174";
const webRoot = resolve(process.cwd(), "apps/web");

export default defineConfig({
  testDir: "./specs",
  testMatch: "messaging-ui-preview.spec.ts",
  outputDir: "./test-results/messaging-ui-preview",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    launchOptions: process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "bun run dev --host 127.0.0.1 --port 5174",
    cwd: webRoot,
    url: `${baseURL}/modules-preview.html?m=36&dark`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
