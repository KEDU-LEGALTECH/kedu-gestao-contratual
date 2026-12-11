import type { Sql } from "./sql.js";
import { pendingOcrWork } from "./ocr-health.js";
const key = "ocrDispatch:v1",
  repo = "KEDU-LEGALTECH/kedu-gestao-contratual",
  workflow = "paddleocr-check.yml";
/** Backup trigger from the existing authenticated cron. No document or credential is returned. */
export async function dispatchPendingOcr(
  db: Sql,
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
  at = Date.now(),
) {
  if (env.KEDU_OCR_DISPATCH_ENABLED !== "true") return { state: "disabled" };
  if (!env.KEDU_GITHUB_ACTIONS_TOKEN) return { state: "configuration_missing" };
  const minute = (at % 86400000) / 60000;
  if (minute < 613 || minute > 1363) return { state: "outside_window" };
  if (
    (
      await db.one(
        "SELECT value FROM settings WHERE key='documentReadingPaused'",
      )
    )?.value === "true"
  )
    return { state: "paused" };
  if (!(await pendingOcrWork(db)).length) return { state: "idle" };
  const reserved = await db.transaction(async () => {
    if (db.dialect === "postgres")
      await db.one(
        "SELECT pg_advisory_xact_lock(hashtext(current_schema() || '.kedu_ocr_dispatch')::bigint)",
      );
    const row = await db.one("SELECT value FROM settings WHERE key=?", key),
      saved = row ? JSON.parse(row.value) : {};
    if (at - Number(saved.at || 0) < 20 * 60000) return false;
    await db.run(
      "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      key,
      JSON.stringify({ at, state: "checking" }),
    );
    return true;
  });
  if (!reserved) return { state: "cooldown" };
  const record = async (state: string, run?: string) => {
    await db.run(
      "UPDATE settings SET value=? WHERE key=?",
      JSON.stringify({ at, state, ...(run ? { run } : {}) }),
      key,
    );
    return { state };
  };
  const headers = {
    Authorization: "Bearer " + env.KEDU_GITHUB_ACTIONS_TOKEN,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  try {
    const url = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}`;
    const active = await request(
      url + "/runs?branch=migracao-supabase&per_page=10",
      { headers, signal: AbortSignal.timeout(15000) },
    );
    if (!active.ok) return record("github_http_" + active.status);
    const data = (await active.json()) as any;
    if (!Array.isArray(data.workflow_runs)) return record("invalid_response");
    const running = data.workflow_runs.find((r: any) =>
      ["queued", "in_progress", "waiting", "pending", "requested"].includes(
        r.status,
      ),
    );
    if (running) return record("already_running", String(running.id));
    const sent = await request(url + "/dispatches", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: "migracao-supabase",
        inputs: { run_worker: true },
      }),
      signal: AbortSignal.timeout(15000),
    });
    return record(
      sent.status === 204 ? "dispatched" : "github_http_" + sent.status,
    );
  } catch {
    return record("connection_failed");
  }
}
