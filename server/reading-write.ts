import { createHash } from "node:crypto";
import type { Sql } from "./sql.js";
import {compatibleReadingJson} from './reading-unicode.js';
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Serialize automated and human writes on the same original. Call inside a transaction. */
export async function lockReading(db: Sql, fileId: string) {
  return db.one(
    "SELECT * FROM processing_files WHERE id=?" +
      (db.dialect === "postgres" ? " FOR UPDATE" : ""),
    fileId,
  );
}
/** A stale OCR snapshot must never overwrite a newer extraction or a human confirmation. */
export async function writeAutomaticReading(
  db: Sql,
  fileId: string,
  expected: string,
  produce: (protectedFields: string[]) => string | null,
  problem?: string,
) {
  return db.transaction(async () => {
    const file = await lockReading(db, fileId);
    if (!file || file.extracted !== expected) return false;
    const previousHash = hash(expected);
    if (
      await db.one(
        "SELECT file_id FROM processing_file_reviews WHERE file_id=? AND extraction_hash=?",
        fileId,
        previousHash,
      )
    )
      return false;
    const protectedFields = (
      await db.all(
        "SELECT field FROM processing_field_reviews WHERE file_id=? AND extraction_hash=?",
        fileId,
        previousHash,
      )
    ).map((r) => r.field);
    const produced = produce(protectedFields);
    if (produced === null) return false;
    const next = compatibleReadingJson(produced);
    if (next === expected) return false;
    const result =
      problem === undefined
        ? await db.run(
            "UPDATE processing_files SET extracted=? WHERE id=? AND extracted=?",
            next,
            fileId,
            expected,
          )
        : await db.run(
            "UPDATE processing_files SET extracted=?,problem=? WHERE id=? AND extracted=?",
            next,
            problem,
            fileId,
            expected,
          );
    if (!result.changes) return false;
    // Only untouched confirmed fields can follow the new extraction hash.
    await db.run(
      "UPDATE processing_field_reviews SET extraction_hash=? WHERE file_id=? AND extraction_hash=?",
      hash(next),
      fileId,
      previousHash,
    );
    await db.run(
      "UPDATE contract_processing SET revision=revision+1 WHERE demand_id=?",
      file.demand_id,
    );
    return true;
  });
}
