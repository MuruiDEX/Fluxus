import path from "node:path";

export const apiOrigin = "http://127.0.0.1:8000";
export const stubOrigin = "http://127.0.0.1:8099";
export const backendDirectory = path.resolve(process.env.FLUXUS_E2E_BACKEND_DIR ?? "../backend");

export function autonomousEnv(): Record<string, string> {
  const database = new URL(process.env.FLUXUS_AUTONOMOUS_E2E_DB ?? "about:blank");
  if (database.protocol !== "postgresql+asyncpg:" || database.hostname !== "127.0.0.1"
    || !database.port || ["5432", "5433", "55433"].includes(database.port)
    || database.pathname !== "/muse_autonomous_e2e" || database.search || database.hash) {
    throw new Error("Set FLUXUS_AUTONOMOUS_E2E_DB to a fresh isolated loopback database.");
  }
  return {
    APP_ENVIRONMENT: "test",
    APP_DATABASE_URL: database.href,
    APP_SESSION_COOKIE_SECURE: "false",
    APP_CORS_ORIGINS: '["http://127.0.0.1:3000"]',
    APP_LLM_PROVIDER: "openai_compat",
    APP_LLM_API_KEY: "autonomous-stub-only",
    APP_LLM_BASE_URL: stubOrigin,
    APP_LLM_MODEL: "e2e-stub",
    APP_LLM_TIMEOUT_S: "60",
    APP_LLM_MAX_RETRIES: "0",
    APP_GOOGLE_OAUTH_CLIENT_ID: "",
    APP_GOOGLE_OAUTH_CLIENT_SECRET: "",
    APP_INTEGRATION_ENCRYPTION_KEY: "",
    APP_USAGE_TARIFFS_JSON:
      '[{"provider":"openai_compat","model":"e2e-stub","input_per_1k":"0.1","output_per_1k":"0.6"}]',
    APP_EXECUTION_LEASE_TTL_S: "3",
    APP_EXECUTION_HEARTBEAT_INTERVAL_S: "0.5",
    APP_EXECUTION_LEASE_WALL_S: "120",
    APP_EXECUTION_WORKER_POLL_S: "0.1",
    APP_EXECUTION_WORKER_CONCURRENCY: "3",
    APP_MAX_ACTIVE_TASKS_PER_PROJECT: "3",
  };
}
