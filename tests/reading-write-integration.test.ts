import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { lockReading, writeAutomaticReading } from "../server/reading-write.js";
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "kedu-reading-race-")),
  "test.sqlite",
);
process.env.NODE_ENV = "test";
process.env.DEMO_SEED = "false";
process.env.GLPI_MODE = "demo";
const { sql, now } = await import("../server/db.js");
test("transação humana vence OCR com snapshot antigo nos dois bancos", async () => {
  await sql.run(
    "INSERT INTO users VALUES('u','Teste','u@test.local','Administrador','unused')",
  );
  await sql.run(
    "INSERT INTO demands(id,type,stage,priority,due,data,created) VALUES('d','Aditivo','Recebido','Normal','','{}',?)",
    now(),
  );
  await sql.run(
    "INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES('f','d','1','hash','Contrato.docx','application/octet-stream',?,'original','',?)",
    Buffer.from("fixture"),
    now(),
  );
  await sql.run(
    "INSERT INTO contract_processing(demand_id,ticket_hash,status,revision,result,updated) VALUES('d','hash','Conferência parcial',1,'{}',?)",
    now(),
  );
  let notify!: () => void;
  const started = new Promise<void>((resolve) => {
    notify = resolve;
  });
  const human = sql.transaction(async () => {
    await lockReading(sql, "f");
    await sql.run(
      "UPDATE processing_files SET extracted='correção humana' WHERE id='f'",
    );
    await sql.run(
      "INSERT INTO processing_field_reviews VALUES('f','cnpj',?,'11.444.777/0001-61','u',?)",
      createHash("sha256").update("correção humana").digest("hex"),
      now(),
    );
    notify();
    await new Promise((r) => setTimeout(r, 40));
  });
  await started;
  const ocr = writeAutomaticReading(sql, "f", "original", () => "OCR antigo");
  await human;
  assert.equal(await ocr, false);
  assert.equal(
    (await sql.one("SELECT extracted FROM processing_files WHERE id='f'"))
      .extracted,
    "correção humana",
  );
  assert.equal(
    (
      await sql.one(
        "SELECT value FROM processing_field_reviews WHERE file_id='f'",
      )
    ).value,
    "11.444.777/0001-61",
  );
});
