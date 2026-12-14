import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "../server/sql.js";
import { dispatchPendingOcr } from "../server/ocr-dispatch.js";
function database() {
  let saved = "";
  return {
    dialect: "sqlite",
    transaction: async (f: any) => f(),
    one: async (q: string) =>
      q.includes("ocrDispatch") || q.includes("key=?")
        ? saved
          ? { value: saved }
          : undefined
        : undefined,
    all: async (q: string) =>
      q.includes("FROM processing_files")
        ? [{ demand_id: "d", created: "2026-12-11", name: "Contrato.pdf", extracted: '{"awaitingOcr":true}' }]
        : [],
    run: async (q: string, ...p: any[]) => {
      saved = q.startsWith("UPDATE") ? p[0] : p[1];
      return { changes: 1 };
    },
  } as Sql;
}
test("cron reserva um disparo e respeita execução ativa, cooldown e ausência de configuração", async () => {
  const db = database(),
    env = {
      KEDU_OCR_DISPATCH_ENABLED: "true",
      KEDU_GITHUB_ACTIONS_TOKEN: "synthetic-token",
    },
    at = Date.parse("2026-12-11T15:00:00Z");
  let requests = 0;
  const request = (async (_url: any, options: any) => {
    requests++;
    if (options.method === "POST") {
      assert.match(options.body, /migracao-supabase/);
      return new Response(null, { status: 204 });
    }
    return Response.json({ workflow_runs: [] });
  }) as typeof fetch;
  assert.equal(
    (await dispatchPendingOcr(db, env, request, at)).state,
    "dispatched",
  );
  assert.equal(requests, 2);
  assert.equal(
    (await dispatchPendingOcr(db, env, request, at + 1000)).state,
    "cooldown",
  );
  assert.equal(requests, 2);
  assert.equal(
    (
      await dispatchPendingOcr(
        database(),
        { KEDU_OCR_DISPATCH_ENABLED: "true" },
        request,
        at,
      )
    ).state,
    "configuration_missing",
  );
  assert.equal(
    (
      await dispatchPendingOcr(
        database(),
        env,
        (async () =>
          Response.json({
            workflow_runs: [{ id: 1, status: "in_progress" }],
          })) as typeof fetch,
        at,
      )
    ).state,
    "already_running",
  );
});
