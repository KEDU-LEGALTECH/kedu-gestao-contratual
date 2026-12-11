// Called only after the encrypted artifact was successfully published by the protected workflow.
import postgres from "postgres";
import { supabaseConfig } from "../server/supabase-config.js";
const schema = process.env.KEDU_PG_SCHEMA || "";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error("Esquema inválido.");
const run = process.env.GITHUB_RUN_ID;
if (!/^\d+$/.test(run || "")) throw Error("Execução GitHub inválida.");
const c = supabaseConfig(),
  db = postgres(c.connection, {
    ssl: c.ssl,
    max: 1,
    connection: { search_path: schema },
    onnotice: () => {},
  });
try {
  await db`INSERT INTO settings(key,value) VALUES('backupVerified:v1',${JSON.stringify({ at: new Date().toISOString(), state: "restored_and_published", runUrl: "https://github.com/KEDU-LEGALTECH/kedu-gestao-contratual/actions/runs/" + run })}) ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
} finally {
  await db.end({ timeout: 5 });
}
