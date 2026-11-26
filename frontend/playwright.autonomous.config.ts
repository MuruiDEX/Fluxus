import { defineConfig, devices } from "@playwright/test";
import { apiOrigin, autonomousEnv, backendDirectory, stubOrigin } from "./e2e/autonomous-env";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "autonomous.spec.ts",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: { baseURL: "http://127.0.0.1:3000", trace: "off" },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"], channel: process.env.FLUXUS_E2E_CHROME_CHANNEL },
  }],
  webServer: [
    { command: "node e2e/llm-stub.mjs --port 8099 --autonomy", url: `${stubOrigin}/health` },
    {
      command: "python -m uvicorn app.main:app --host 127.0.0.1 --port 8000",
      cwd: backendDirectory, env: autonomousEnv(), url: `${apiOrigin}/api/v1/readiness`,
    },
    { command: "npm run start -- --port 3000", url: "http://127.0.0.1:3000/" },
  ],
});
