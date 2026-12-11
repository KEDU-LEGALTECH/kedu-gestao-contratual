import postgres from "postgres";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { supabaseConfig } from "./supabase-config.js";
import { boundedDownload } from "./bounded-download.js";
import { sameRequestedValue } from "./request-expectations.js";
import { readingFilename } from "./reading-format.js";
// A measurement must not turn on remote paid reading or initialize/migrate the portal database.
process.env.DOCUMENT_VISION_ENABLED = "false";
process.env.GEMINI_PAID_DATA_APPROVED = "false";
process.env.READING_CACHE = "off";
const { readProcessingFile } = await import("./file-reading.js");
const args = process.argv.slice(2),
  option = (name: string) => args[args.indexOf(name) + 1];
const limit = args.includes("--limit") ? Number(option("--limit")) : 20;
if (!Number.isInteger(limit) || limit < 1 || limit > 100)
  throw Error("Use limite de amostra entre 1 e 100.");
const schema = process.env.KEDU_PG_SCHEMA || "";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema))
  throw Error("Informe explicitamente KEDU_PG_SCHEMA para medir o Supabase.");
const config = supabaseConfig();
if (!config.key) throw Error("Chave do Storage ausente.");
const db = postgres(config.connection, {
  ssl: config.ssl,
  max: 1,
  connection: { search_path: schema },
  onnotice: () => {},
});
let source: any[] = [];
try {
  await db.begin("isolation level repeatable read read only", async (tx) => {
    source =
      await tx`SELECT g.original_hash,g.field,g.value,g.evidence,g.author,g.created,f.id,f.name,f.bytes_sha256,f.bytes_size,f.bytes FROM reading_gold_fields g JOIN processing_files f ON f.id=g.file_id WHERE g.evidence<>'' AND g.author<>'' ORDER BY g.created DESC`;
  });
} finally {
  await db.end({ timeout: 5 });
}
const groups = new Map<string, any[]>();
for (const row of source) {
  if (!groups.has(row.original_hash)) groups.set(row.original_hash, []);
  groups.get(row.original_hash)!.push(row);
}
const formats: Record<
  string,
  {
    files: number;
    fields: number;
    correct: number;
    missing: number;
    different: number;
    failed: number;
  }
> = {};
let ambiguous = 0,
  sampled = 0;
for (const [hash, entries] of groups) {
  if (sampled >= limit) break;
  const expected = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const row of entries) {
    if (
      expected.has(row.field) &&
      !sameRequestedValue(row.field, expected.get(row.field)!, row.value)
    )
      conflicts.add(row.field);
    else expected.set(row.field, row.value);
  }
  for (const field of conflicts) {
    expected.delete(field);
    ambiguous++;
  }
  if (!expected.size) continue;
  const file = entries[0];
  let bytes: Buffer;
  if (file.bytes?.length) bytes = Buffer.from(file.bytes);
  else {
    if (file.bytes_sha256 !== hash) continue;
    const response = await fetch(
      `${config.project}/storage/v1/object/authenticated/${config.bucket}/sha256/${hash.slice(0, 2)}/${hash}`,
      {
        headers: { apikey: config.key, Authorization: "Bearer " + config.key },
        signal: AbortSignal.timeout(120000),
      },
    );
    if (!response.ok)
      throw Error("Original do gabarito indisponível no Storage.");
    bytes = await boundedDownload(response, 20 * 1024 * 1024);
  }
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw Error("Hash do original não corresponde ao gabarito.");
  const format = readingFilename(bytes, file.name)
    .split(".")
    .pop()!
    .toLowerCase();
  const stats = (formats[format] ||= {
    files: 0,
    fields: 0,
    correct: 0,
    missing: 0,
    different: 0,
    failed: 0,
  });
  stats.files++;
  sampled++;
  const reading = await readProcessingFile(bytes, file.name);
  if (reading.problem || reading.incomplete) stats.failed++;
  for (const [field, value] of expected) {
    stats.fields++;
    const actual = reading.fields[field] || [];
    if (!actual.length) stats.missing++;
    else if (actual.length === 1 && sameRequestedValue(field, value, actual[0]))
      stats.correct++;
    else stats.different++;
  }
}
const fields = Object.values(formats).reduce((s, r) => s + r.fields, 0),
  correct = Object.values(formats).reduce((s, r) => s + r.correct, 0);
const report = {
  at: new Date().toISOString(),
  source: "Supabase + Storage",
  schema,
  independentReference:
    "Campos conferidos no original e atribuídos a autor; GLPI não é gabarito",
  files: sampled,
  fields,
  correct,
  accuracy: fields ? correct / fields : null,
  ambiguousReferenceFields: ambiguous,
  formats,
  limitation: fields
    ? "A amostra mede somente os campos e formatos conferidos; não comprova todos os documentos."
    : "Sem gabarito independente: precisão ainda não mensurada.",
};
const path = resolve(
  args.includes("--report")
    ? option("--report")
    : "data/production-reading-benchmark.json",
);
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log(JSON.stringify(report));
