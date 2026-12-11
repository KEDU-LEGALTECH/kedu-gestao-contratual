// Metadata and originals stay on the authorized runner. No portal runtime import or migration.
import postgres from "postgres";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { supabaseConfig } from "../server/supabase-config.js";
import { boundedDownload } from "../server/bounded-download.js";
import {
  objectFromPath,
  verifyBackupObject,
  verifyReferences,
  type BackupManifest,
} from "../server/backup-manifest.js";
const exec = promisify(execFile),
  schema = process.env.KEDU_PG_SCHEMA || "",
  out = resolve(process.env.KEDU_BACKUP_DIR || "");
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || !process.env.KEDU_BACKUP_DIR)
  throw Error("Diretório e esquema de backup precisam ser explícitos.");
const config = supabaseConfig();
if (!config.key) throw Error("Chave de leitura do Storage ausente.");
const restoreUrl = new URL(process.env.KEDU_RESTORE_URL || "");
if (
  !["localhost", "127.0.0.1"].includes(restoreUrl.hostname) ||
  restoreUrl.pathname !== "/kedu_restore"
)
  throw Error(
    "Restauração de teste permitida somente no banco local descartável kedu_restore.",
  );
const source = postgres(config.connection, {
  ssl: config.ssl,
  max: 1,
  onnotice: () => {},
});
const manifest: BackupManifest = {
  version: 1,
  created: new Date().toISOString(),
  schema,
  bucket: config.bucket,
  tables: {},
  objects: [],
};
await mkdir(join(out, "objects"), { recursive: true });
try {
  await source.begin(
    "isolation level repeatable read read only",
    async (tx) => {
      const snapshot = (await tx`SELECT pg_export_snapshot() AS id`)[0].id;
      const tables =
        await tx`SELECT tablename FROM pg_tables WHERE schemaname=${schema} ORDER BY tablename`;
      for (const { tablename } of tables) {
        if (!/^[a-z_][a-z0-9_]*$/.test(tablename))
          throw Error("Tabela não reconhecida.");
        manifest.tables[tablename] = Number(
          (
            await tx.unsafe(
              `SELECT COUNT(*) AS n FROM "${schema}"."${tablename}"`,
            )
          )[0].n,
        );
      }
      if (tables.length < 20) throw Error("Esquema incompleto para backup.");
      const objects =
        await tx`SELECT name,metadata FROM storage.objects WHERE bucket_id=${config.bucket} AND name LIKE 'sha256/%' ORDER BY name`;
      manifest.objects = objects.map((r) =>
        objectFromPath(
          r.name,
          Number(r.metadata?.size ?? r.metadata?.contentLength),
        ),
      );
      const refs = await tx.unsafe(
        `SELECT bytes_sha256 AS hash,bytes_size AS size FROM "${schema}".processing_files WHERE bytes_sha256 IS NOT NULL AND bytes_size>0`,
      );
      verifyReferences(refs as any, manifest.objects);
      // pg_dump imports this exact read snapshot, so manifest row counts and dump agree under live writes.
      await exec(
        process.env.KEDU_PG_DUMP || "pg_dump",
        [
          "--format=custom",
          "--no-owner",
          "--no-privileges",
          "--schema=" + schema,
          "--snapshot=" + snapshot,
          "--dbname=" + config.connection,
          "--file=" + join(out, "database.dump"),
        ],
        { timeout: 900000, maxBuffer: 1024 * 1024 },
      );
    },
  );
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 2 }, async () => {
      while (cursor < manifest.objects.length) {
        const object = manifest.objects[cursor++];
        const response = await fetch(
          `${config.project}/storage/v1/object/authenticated/${config.bucket}/${object.path}`,
          {
            headers: {
              apikey: config.key,
              Authorization: "Bearer " + config.key,
            },
            signal: AbortSignal.timeout(120000),
          },
        );
        if (!response.ok)
          throw Error(
            "Falha ao baixar objeto do backup (HTTP " + response.status + ").",
          );
        const bytes = await boundedDownload(response, object.size);
        verifyBackupObject(object, bytes);
        await writeFile(join(out, "objects", object.sha256), bytes, {
          mode: 0o600,
        });
      }
    }),
  );
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    { mode: 0o600 },
  );
  await exec(
    process.env.KEDU_PG_RESTORE || "pg_restore",
    [
      "--exit-on-error",
      "--no-owner",
      "--no-privileges",
      "--dbname=" + restoreUrl.toString(),
      join(out, "database.dump"),
    ],
    {
      env: { ...process.env, PGSSLMODE: "disable" },
      timeout: 900000,
      maxBuffer: 1024 * 1024,
    },
  );
  const restored = postgres(restoreUrl.toString(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    for (const [table, count] of Object.entries(manifest.tables))
      if (
        Number(
          (
            await restored.unsafe(
              `SELECT COUNT(*) AS n FROM "${schema}"."${table}"`,
            )
          )[0].n,
        ) !== count
      )
        throw Error("Contagem de tabela diverge após restaurar.");
    const refs = await restored.unsafe(
      `SELECT bytes_sha256 AS hash,bytes_size AS size FROM "${schema}".processing_files WHERE bytes_sha256 IS NOT NULL AND bytes_size>0`,
    );
    verifyReferences(refs as any, manifest.objects);
    for (const object of manifest.objects)
      verifyBackupObject(
        object,
        await readFile(join(out, "objects", object.sha256)),
      );
  } finally {
    await restored.end();
  }
  console.log(
    JSON.stringify({
      restored: true,
      tables: Object.keys(manifest.tables).length,
      objects: manifest.objects.length,
      bytes: manifest.objects.reduce((s, o) => s + o.size, 0),
    }),
  );
} catch {
  console.error(
    "Backup completo não validado. Nenhum arquivo deve ser publicado como recuperação comprovada.",
  );
  process.exitCode = 1;
} finally {
  await source.end({ timeout: 5 });
}
