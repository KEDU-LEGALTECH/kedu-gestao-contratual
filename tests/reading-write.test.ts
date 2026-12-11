import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { sqliteSql } from "../server/sql.js";
import { writeAutomaticReading } from "../server/reading-write.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
test("OCR desatualizado preserva a correção, revisões e versão atuais", async () => {
  const db = new DatabaseSync(":memory:"),
    sql = sqliteSql(db);
  db.exec(
    "CREATE TABLE processing_files(id TEXT,extracted TEXT,problem TEXT,demand_id TEXT);CREATE TABLE processing_field_reviews(file_id TEXT,field TEXT,extraction_hash TEXT);CREATE TABLE processing_file_reviews(file_id TEXT,extraction_hash TEXT);CREATE TABLE contract_processing(demand_id TEXT,revision INTEGER)",
  );
  db.exec(
    "INSERT INTO processing_files VALUES('f','corrigido','','d');INSERT INTO contract_processing VALUES('d',2)",
  );
  try {
    assert.equal(
      await writeAutomaticReading(sql, "f", "antigo", () => "OCR"),
      false,
    );
    assert.equal(
      (await sql.one("SELECT extracted FROM processing_files")).extracted,
      "corrigido",
    );
    await sql.run(
      "INSERT INTO processing_field_reviews VALUES('f','cnpj',?)",
      hash("corrigido"),
    );
    assert.equal(
      await writeAutomaticReading(sql, "f", "corrigido", (fields) => {
        assert.deepEqual(fields, ["cnpj"]);
        return "mesmo-cnpj+outro-campo";
      }),
      true,
    );
    assert.equal(
      (await sql.one("SELECT extraction_hash FROM processing_field_reviews"))
        .extraction_hash,
      hash("mesmo-cnpj+outro-campo"),
    );
    assert.equal(
      (await sql.one("SELECT revision FROM contract_processing")).revision,
      3,
    );
    await sql.run(
      "INSERT INTO processing_file_reviews VALUES('f',?)",
      hash("mesmo-cnpj+outro-campo"),
    );
    assert.equal(
      await writeAutomaticReading(
        sql,
        "f",
        "mesmo-cnpj+outro-campo",
        () => "outra",
      ),
      false,
    );
  } finally {
    db.close();
  }
});
