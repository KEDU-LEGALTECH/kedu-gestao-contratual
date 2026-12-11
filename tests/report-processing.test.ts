import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "kedu-report-processing-")),
  "test.sqlite",
);
process.env.NODE_ENV = "test";
process.env.DEMO_SEED = "false";
process.env.GLPI_MODE = "demo";
const { run, now, hash, sql, sessionKey } = await import("../server/db.js");
const { ensureProcessing, saveProcessingResult } =
  await import("../server/contract-processing.js");
await sql.run(
  "INSERT INTO users VALUES('u','Administrador','admin@test.local','Administrador',?)",
  hash("senha-de-teste-12345"),
);
await sql.run(
  "INSERT INTO sessions VALUES(?,'u',?)",
  sessionKey("session"),
  Date.now() + 60000,
);
await sql.run(
  "INSERT INTO schools VALUES('s','Escola teste','Escola teste','11.444.777/0001-61','','')",
);
for (const [id, stage, status] of [
  ["pending", "Recebido", "2"],
  ["canceled", "Cancelado", "2"],
  ["solved", "Recebido", "5"],
  ["closed", "Recebido", "6"],
]) {
  await sql.run(
    "INSERT INTO demands(id,glpi_id,school_id,type,stage,priority,owner,due,data,created) VALUES(?,?,?,'Contrato educacional',?,'Normal','u',?,'{}',?)",
    id,
    id,
    "s",
    stage,
    ["solved", "closed"].includes(id) ? "2000-01-01" : "",
    now(),
  );
  await sql.run(
    "INSERT INTO glpi_tickets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    id,
    "real",
    "Contrato educacional",
    status,
    "hash-" + id,
    JSON.stringify({
      title: "Contrato educacional",
      content: "",
      documents: [],
    }),
    "{}",
    "vinculado",
    id,
    now(),
    now(),
    null,
  );
  await ensureProcessing(id);
  await saveProcessingResult(id);
}
const { default: app } = await import("../server/index.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.on("listening", r));
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as any).port}`;
test("Relatório e CSV mostram a etapa de processamento e preservam cancelamentos", async () => {
  const headers = { Cookie: "session=session" },
    res = await fetch(base + "/api/reports", { headers });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(
    body.byStage.find((r: any) => r.stage === "Aguardando análise").count,
    1,
  );
  assert.equal(body.byStage.find((r: any) => r.stage === "Cancelado").count, 1);
  assert.equal(body.divergences.length, 1);
  assert.equal(body.divergences[0].id, "pending");
  assert.deepEqual(body.byKind, [{ name: "Contrato novo", count: 4 }]);
  assert.deepEqual(body.byCategory, [{ name: "Sem categoria", count: 4 }]);
  assert.deepEqual(body.byType, [{ name: "Contrato educacional", count: 4 }]);
  assert.deepEqual(body.sla.byStatus, [
    { name: "Sem prazo no GLPI", count: 4 },
  ]);
  assert.equal(body.sla.concluded, 0);
  const csv = await fetch(base + "/api/reports.csv", { headers });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /Aguardando análise/);
  assert.match(text, /Cancelado/);
});
test("Relatório separa chamados encerrados no GLPI sem apagar suas pendências", async () => {
  const headers = { Cookie: "session=session" },
    body = await (await fetch(base + "/api/reports", { headers })).json();
  assert.equal(
    body.byStage.find((r: any) => r.stage === "Solucionado no GLPI").count,
    1,
  );
  assert.equal(
    body.byStage.find((r: any) => r.stage === "Fechado no GLPI").count,
    1,
  );
  assert.ok(
    !body.divergences.some((d: any) => ["solved", "closed"].includes(d.id)),
  );
  assert.deepEqual(
    body.closedPendencies.map((d: any) => [d.id, d.status, d.glpiStage]).sort(),
    [
      ["closed", "Aguardando análise", "Fechado no GLPI"],
      ["solved", "Aguardando análise", "Solucionado no GLPI"],
    ],
  );
  assert.equal(body.overdue, 0);
  const text = await (
    await fetch(base + "/api/reports.csv", { headers })
  ).text();
  assert.match(text, /Solucionado no GLPI/);
  assert.match(text, /Fechado no GLPI/);
  // List and report share one stage rule, so both give the same count for the same demands.
  const { demandDisplayStage } = await import("../shared/glpi-ticket-meta.js");
  const boot = await (await fetch(base + "/api/bootstrap", { headers })).json();
  for (const stage of [
    "Aguardando análise",
    "Solucionado no GLPI",
    "Fechado no GLPI",
  ])
    assert.equal(
      boot.demands.filter((d: any) => demandDisplayStage(d) === stage).length,
      body.byStage.find((r: any) => r.stage === stage).count,
    );
});
test("Saúde do servidor não exige login nem expõe dados internos", async () => {
  const res = await fetch(base + "/healthz");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok" });
});
test("Bootstrap entrega status e prioridade da origem para as abas de Demandas", async () => {
  await sql.run(
    "UPDATE glpi_tickets SET status='4',payload=json_set(payload,'$.priority','5') WHERE external_id='pending'",
  );
  const res = await fetch(base + "/api/bootstrap", {
    headers: { Cookie: "session=session" },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const d = body.demands.find((d: any) => d.id === "pending");
  assert.deepEqual(d.glpiOrigin, { status: "4", priority: "5" });
  const { matchesDemandQueue } = await import("../shared/glpi-ticket-meta.js");
  assert.equal(
    body.demands.filter((d: any) => matchesDemandQueue(d, "pending")).length,
    1,
  );
  assert.equal(
    body.demands.filter((d: any) => matchesDemandQueue(d, "open")).length,
    1,
  );
});

test("Soluções do período incluem chamado aberto antes da importação e CSV mantém datas distintas", async () => {
  await sql.run(
    "INSERT INTO demands(id,glpi_id,school_id,type,stage,priority,owner,due,data,created) VALUES('carry','900','s','Parcelamento','Recebido','Normal','u','','{}','2026-12-10T12:00:00Z')",
  );
  const payload = {
    title: "Parcelamento fictício",
    category: "JURIDICO > CONTRATOS",
    created: "2026-11-01 12:00:00",
    solved: "2026-12-02 12:00:00",
    closed: "2026-12-03 12:00:00",
    slaDue: "2026-12-04 12:00:00",
    documents: [],
  };
  await sql.run(
    "INSERT INTO glpi_tickets VALUES('900','real','Parcelamento','6','hash-carry',?,'{}','vinculado','carry',?,?,NULL)",
    JSON.stringify(payload),
    now(),
    now(),
  );
  const headers = { Cookie: "session=session" },
    query = "?from=2026-12-01&to=2026-12-11&type=Parcelamento";
  const body = await (
      await fetch(base + "/api/reports" + query, { headers })
    ).json(),
    m = body.management;
  assert.equal(m.totals.opened, 0);
  assert.equal(m.totals.solved, 1);
  assert.equal(m.totals.closed, 1);
  assert.equal(m.totals.finalized, 1);
  assert.equal(m.byType[0].withDeadline, 1);
  assert.equal(m.byType[0].onTime, 1);
  assert.equal(m.rows[0].glpi_id, "900");
  assert.equal(m.totals.average, 31);
  const csv = await (
    await fetch(base + "/api/reports.csv" + query, { headers })
  ).text();
  assert.match(csv, /Chamado GLPI/);
  assert.match(csv, /"900";"carry";/);
  assert.match(
    csv,
    /"2026-11-01 12:00:00";"2026-12-02 12:00:00";"2026-12-03 12:00:00"/,
  );
  await sql.run(
    "INSERT INTO users VALUES('sol','Solicitante','sol@test.local','Solicitante','unused')",
  );
  await sql.run(
    "INSERT INTO sessions VALUES(?,'sol',?)",
    sessionKey("sol-session"),
    Date.now() + 60000,
  );
  const restricted = await (
    await fetch(base + "/api/reports" + query + "&owner=u", {
      headers: { Cookie: "session=sol-session" },
    })
  ).json();
  assert.equal(restricted.management.rows.length, 0);
  assert.equal(restricted.management.totals.backlog, 0);
  const denied = await fetch(base + "/api/uploads", {
    method: "POST",
    headers: {
      Cookie: "session=sol-session",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ size: 5000000, purpose: "/templates" }),
  });
  assert.equal(denied.status, 403);
});

test("classificação em lote é atômica, exige confirmação e recusa versão obsoleta", async () => {
  for (const id of ["o1", "o2"]) {
    await sql.run(
      "INSERT INTO schools VALUES(?,?,'Fornecedor fictício',?,'','')",
      id,
      id,
      id === "o1" ? "11.222.333/0001-81" : "01.234.567/0001-95",
    );
    await sql.run(
      "INSERT INTO organization_classifications(school_id,kind) VALUES(?,'Aguardando classificação')",
      id,
    );
  }
  const headers = {
      Cookie: "session=session",
      "Content-Type": "application/json",
    },
    body = {
      kind: "Fornecedor",
      note: "Documentos fictícios conferidos para as duas organizações.",
      attested: true,
      items: [
        { id: "o1", expected_version: 1 },
        { id: "o2", expected_version: 2 },
      ],
    };
  let response = await fetch(base + "/api/organizations/classifications", {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 409);
  assert.equal(
    (
      await sql.one(
        "SELECT kind FROM organization_classifications WHERE school_id='o1'",
      )
    ).kind,
    "Aguardando classificação",
    "primeiro registro também deve ser revertido",
  );
  body.items[1].expected_version = 1;
  response = await fetch(base + "/api/organizations/classifications", {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).updated, 2);
  response = await fetch(base + "/api/organizations/classifications", {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 409);
});
