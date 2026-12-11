import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  needsDeferredOcr,
  needsReadingRecovery,
  readingSnapshot,
} from "../server/reading-recovery-policy.js";
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "kedu-mixed-")),
  "test.sqlite",
);
process.env.NODE_ENV = "test";
process.env.DEMO_SEED = "false";
process.env.KEDU_ROLE = "api";
process.env.GLPI_MODE = "demo";
process.env.KEDU_OCR_RUNTIME = join(
  tmpdir(),
  "missing-kedu-paddle-runtime.json",
);
const { sql, now } = await import("../server/db.js");
const { queueCurrentReading, runReadingCycle } =
  await import("../server/contract-processing.js");
test("demanda mista mantém reserva do OCR durante varredura da API, inclusive após esgotamento legado", async () => {
  await sql.run(
    "INSERT INTO demands(id,glpi_id,type,stage,priority,due,data,created) VALUES('d','42','Contrato de garantia','Recebido','Normal','','{}',?)",
    now(),
  );
  const raw = {
    title: "Análise contratual",
    content: "",
    documents: [
      { id: "1", name: "Contrato.pdf" },
      { id: "2", name: "anexo.pdf" },
    ],
    documentsAvailable: true,
    followups: [],
  };
  await sql.run(
    "INSERT INTO glpi_tickets VALUES('42','real','Contrato','2','hash',?,'{}','vinculado','d',?,?,NULL)",
    JSON.stringify(raw),
    now(),
    now(),
  );
  for (const [id, reading] of [
    [
      "1",
      { awaitingOcr: true, problem: "Aguardando OCR", text: "", fields: {} },
    ],
    [
      "2",
      {
        triageOnly: true,
        text: "Texto de identificação do anexo, sem natureza definida",
        fields: {},
      },
    ],
  ] as const)
    await sql.run(
      "INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,'d',?,'hash',?,'application/pdf',?,?,'',?)",
      "f" + id,
      id,
      id === "1" ? "Contrato.pdf" : "anexo.pdf",
      Buffer.from("synthetic"),
      JSON.stringify(reading),
      now(),
    );
  await sql.run(
    "INSERT INTO reading_jobs(demand_id,ticket_hash,state,attempts,available_at,updated,last_error) VALUES('d','hash','exhausted',3,0,0,'Leitura anterior')",
  );
  await queueCurrentReading("d");
  let job = await sql.one("SELECT * FROM reading_jobs WHERE demand_id='d'");
  assert.match(job.last_error, /^ocr-worker:/);
  assert.equal(job.state, "queued");
  assert.equal(job.attempts, 0);
  await runReadingCycle(1000);
  job = await sql.one("SELECT * FROM reading_jobs WHERE demand_id='d'");
  assert.match(job.last_error, /^ocr-worker:/);
  assert.equal(
    job.attempts,
    0,
    "API não pode consumir tentativas do OCR por causa do outro anexo digital",
  );
});
test("páginas explicitamente pendentes impedem falsa cobertura completa sem alterar o snapshot original", () => {
  const extracted = JSON.stringify({
    incomplete: false,
    pages: 3,
    completedPages: [1],
    pendingPages: [2, 3],
    text: "Contrato",
    fields: { cnpj: ["11.444.777/0001-61"] },
  });
  assert.equal(needsDeferredOcr(extracted), true);
  assert.equal(needsReadingRecovery({ byteLength: 50, extracted }), true);
  assert.equal(readingSnapshot(extracted).incomplete, true);
  assert.equal(JSON.parse(extracted).incomplete, false);
});
