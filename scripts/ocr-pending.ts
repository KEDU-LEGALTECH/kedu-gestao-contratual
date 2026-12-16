// Counts current-version scans and legacy partial readings for the deferred worker,
// so a run without pending files ends before installing PaddleOCR.
import { appendFileSync } from "node:fs";
import postgres from "postgres";
import {deferredRecoveryVersion} from '../server/reading-recovery-policy.js';
import {pendingOcrWork,runnableOcrWork} from "../server/ocr-health.js";
import {postgresSql} from "../server/sql.js";
import { supabaseConfig } from "../server/supabase-config.js";
import {recoverReadingUnicode} from '../server/reading-unicode-recovery.js';

const schema = process.env.KEDU_PG_SCHEMA || "kedu";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error("KEDU_PG_SCHEMA inválido.");
const config = supabaseConfig(process.env);
const pg = postgres(config.connection, { ssl: config.ssl as any, max: 1, onnotice: () => {}, connection: { search_path: schema } });
try {
  // Repair legacy derived JSON before the read-only queue query uses jsonb.
  // Idempotent and schema-local; archives old metadata, never edits originals.
  await recoverReadingUnicode(postgresSql(pg));
  const {work,runnable}=await pg.begin('read only',async tx=>{const sql=postgresSql(tx as any);const work=await pendingOcrWork(sql);return {work,runnable:await runnableOcrWork(sql,work,deferredRecoveryVersion)};});
  const n=work.length,files=work.filter(w=>w.kind==='file').length,targets=work.filter(w=>w.kind==='targeted').length;
  console.log(`Pendências de OCR: ${files} arquivo(s), ${targets} demanda(s) com releitura direcionada; ${runnable.length} trabalho(s) com tentativa elegível.`);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,`\n${process.env.KEDU_OCR_REPORT_LABEL||'Antes do processamento'}: **${files} arquivo(s) e ${targets} demanda(s) com releitura direcionada**.\nUma execução concluída não significa que toda a fila foi lida.\n`);
  const state=await pg.begin('read only',async tx=>tx`SELECT key,value FROM settings WHERE key IN ('ocrMonitor:v1','documentReadingPaused')`);
  const monitor=state.find(r=>r.key==='ocrMonitor:v1');
  const progress=Date.parse(monitor?JSON.parse(monitor.value).lastProgressAt||'':'')||0;
  const paused=state.find(r=>r.key==='documentReadingPaused')?.value==='true';
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pendentes=${n}\nrunnable=${paused?0:runnable.length}\nprogress=${progress}\npaused=${paused}\n`);
} finally {
  await pg.end({ timeout: 5 });
}
