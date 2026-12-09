// Counts current-version scans and legacy partial readings for the deferred worker,
// so a run without pending files ends before installing PaddleOCR.
import { appendFileSync } from "node:fs";
import postgres from "postgres";
import {currentReadingFileSql} from "../server/current-reading-file.js";
import { supabaseConfig } from "../server/supabase-config.js";

const schema = process.env.KEDU_PG_SCHEMA || "kedu";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error("KEDU_PG_SCHEMA inválido.");
const config = supabaseConfig(process.env);
const pg = postgres(config.connection, { ssl: config.ssl as any, max: 1, onnotice: () => {}, connection: { search_path: schema } });
try {
  const [{ n }] = await pg.begin('read only', tx => tx.unsafe(`SELECT count(*)::int AS n FROM processing_files f
    JOIN demands d ON d.id = f.demand_id
    JOIN glpi_tickets t ON t.external_id = d.glpi_id
    WHERE ${currentReadingFileSql('f','t.hash','_rowid')} AND (f.extracted::jsonb->'awaitingOcr' = 'true'::jsonb OR f.extracted::jsonb->'incomplete' = 'true'::jsonb)
      AND t.mode='real' AND t.status NOT IN ('5','6') AND d.stage NOT IN ('Concluído','Cancelado','Em assinatura')
      AND (coalesce(f.bytes_size,0)+coalesce(octet_length(f.bytes),0))>0`));
  console.log(`Arquivos aguardando OCR: ${n}`);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,`\n${process.env.KEDU_OCR_REPORT_LABEL||'Antes do processamento'}: **${n} arquivo(s) aguardando OCR**.\nUma execução concluída não significa que toda a fila foi lida.\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pendentes=${n}\n`);
} finally {
  await pg.end({ timeout: 5 });
}
