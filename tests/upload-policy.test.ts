import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { sqliteSql } from "../server/sql.js";
import { reserveUpload, claimUpload } from "../server/upload-policy.js";
import { boundedDownload } from "../server/bounded-download.js";
test("reserva exige finalidade, permissão, cota compartilhada e consumo único", async () => {
  const db = new DatabaseSync(":memory:"),
    sql = sqliteSql(db),
    admin = { id: "u", role: "Administrador" };
  db.exec(readFileSync("migrations/023.sql", "utf8"));
  db.exec(
    "CREATE TABLE demands(id TEXT,owner TEXT);INSERT INTO demands VALUES('d','u')",
  );
  try {
    await assert.rejects(
      reserveUpload(
        sql,
        { id: "c", role: "Consulta" },
        "x",
        "/demands/d/signature",
        10,
        1000,
      ),
      /permissão/,
    );
    await assert.rejects(
      reserveUpload(
        sql,
        { id: "s", role: "Solicitante" },
        "x",
        "/demands/d/signature",
        10,
        1000,
      ),
      /permissão/,
    );
    await assert.rejects(
      reserveUpload(sql, admin, "x", "/outro", 10, 1000),
      /Destino/,
    );
    await reserveUpload(sql, admin, "one", "/demands/d/signature", 10, 1000);
    await assert.rejects(
      claimUpload(sql, admin, "one", "/templates", 1001),
      /expirado/,
    );
    assert.equal(
      await claimUpload(sql, admin, "one", "/demands/d/signature", 1001),
      10,
    );
    await assert.rejects(
      claimUpload(sql, admin, "one", "/demands/d/signature", 1001),
      /utilizado/,
    );
    for (let i = 1; i < 10; i++)
      await reserveUpload(
        sql,
        admin,
        String(i),
        "/demands/d/signature",
        10,
        1000,
      );
    await assert.rejects(
      reserveUpload(sql, admin, "extra", "/demands/d/signature", 10, 1000),
      /por hora/,
    );
  } finally {
    db.close();
  }
});
test("download interrompe resposta grande mesmo sem Content-Length", async () => {
  let canceled = false;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(8));
    },
    cancel() {
      canceled = true;
    },
  });
  await assert.rejects(boundedDownload(new Response(stream), 10), /limite/);
  assert.equal(canceled, true);
  assert.deepEqual(
    await boundedDownload(new Response(new Uint8Array([1, 2])), 2),
    Buffer.from([1, 2]),
  );
  await assert.rejects(
    boundedDownload(
      new Response("abc", { headers: { "content-length": "300" } }),
      2,
    ),
    /limite/,
  );
});
