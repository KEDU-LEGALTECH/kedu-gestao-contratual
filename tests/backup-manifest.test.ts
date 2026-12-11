import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  objectFromPath,
  verifyBackupObject,
  verifyReferences,
} from "../server/backup-manifest.js";
test("restauração exige objeto de tamanho e hash corretos para cada referência do banco", () => {
  const bytes = Buffer.from("anexo fictício"),
    hash = createHash("sha256").update(bytes).digest("hex"),
    object = objectFromPath(`sha256/${hash.slice(0, 2)}/${hash}`, bytes.length);
  verifyBackupObject(object, bytes);
  verifyReferences([{ hash, size: bytes.length }], [object]);
  assert.throws(
    () => verifyBackupObject(object, Buffer.from("corrompido")),
    /confere/,
  );
  assert.throws(
    () => verifyReferences([{ hash, size: bytes.length }], []),
    /ausente/,
  );
  assert.throws(() => objectFromPath("../original", 10), /inválido/);
});
