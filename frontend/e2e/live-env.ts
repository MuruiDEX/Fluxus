import path from "node:path";

export const liveBackendDirectory = path.resolve(process.env.FLUXUS_E2E_BACKEND_DIR ?? "../backend");
export const isolatedLiveDatabase = process.env.FLUXUS_LEGACY_E2E_DB;
export const liveDatabase = isolatedLiveDatabase ?? "postgresql+asyncpg://muse:muse@127.0.0.1:5432/muse";
if (isolatedLiveDatabase) {
  const url = new URL(isolatedLiveDatabase);
  if (url.protocol !== "postgresql+asyncpg:" || url.hostname !== "127.0.0.1" || !url.port
    || ["5432", "5433", "55433"].includes(url.port)
    || url.pathname !== "/muse_live_e2e" || url.search || url.hash) {
    throw new Error("FLUXUS_LEGACY_E2E_DB must address the isolated muse_live_e2e loopback database.");
  }
}

export const liveApiEnv = {
  APP_ENVIRONMENT: "test",
  APP_DATABASE_URL: liveDatabase,
  APP_SESSION_COOKIE_SECURE: "false",
  APP_CORS_ORIGINS: '["http://127.0.0.1:3000"]',
  APP_LLM_PROVIDER: "openai_compat",
  APP_LLM_API_KEY: "e2e-dummy-key",
  APP_LLM_BASE_URL: "http://127.0.0.1:8099",
  APP_LLM_MODEL: "e2e-stub",
  APP_USAGE_TARIFFS_JSON:
    '[{"provider":"openai_compat","model":"e2e-stub","input_per_1k":"0.01","output_per_1k":"0.03","source":"e2e"}]',
  APP_GOOGLE_OAUTH_CLIENT_ID: "",
  APP_GOOGLE_OAUTH_CLIENT_SECRET: "",
  APP_INTEGRATION_ENCRYPTION_KEY: "",
};
