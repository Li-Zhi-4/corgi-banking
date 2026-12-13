/**
 * Where Replay and Inject duplicate post to: this app's own `/api/webhooks/increase`.
 *
 * The request's Host header is client-controlled, so it is only trusted when it names this machine
 * (local development). Otherwise the URL comes from configuration: `APP_BASE_URL` if set, then
 * Vercel's production domain. Anything else refuses rather than post a signed body to a host a
 * caller chose.
 */

type EnvSource = Record<string, string | undefined>;

const WEBHOOK_PATH = "/api/webhooks/increase";
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export function ownWebhookUrl(env: EnvSource, host: string | null): string {
  if (env.APP_BASE_URL) return new URL(WEBHOOK_PATH, env.APP_BASE_URL).toString();
  if (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}${WEBHOOK_PATH}`;
  }
  if (host && LOCAL_HOST.test(host)) return `http://${host}${WEBHOOK_PATH}`;
  throw new Error("Can't work out this app's own URL for a replay: set APP_BASE_URL.");
}
