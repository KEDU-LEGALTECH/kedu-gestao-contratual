import type {Sql} from './sql.js';
import {currentReadingFileSql} from './current-reading-file.js';
import {targetedReadingTargets} from './targeted-reading.js';
import {isFilledContract,contractReadingScope} from './contract-reading-scope.js';

const monitorKey='ocrMonitor:v1';
export type OcrMonitor={waitingSince?:string;lastStartedAt?:string;lastHeartbeatAt?:string;lastFinishedAt?:string;lastProgressAt?:string;outcome?:'running'|'completed'|'paused'|'failed'};
/** Metadata only. Originals and document text never enter the monitoring response. */
export async function pendingOcrWork(sql:Sql){
 const pending=sql.dialect==='postgres'?"(f.extracted::jsonb->'awaitingOcr'='true'::jsonb OR f.extracted::jsonb->'incomplete'='true'::jsonb OR COALESCE(jsonb_array_length(f.extracted::jsonb->'pendingPages'),0)>0)":"(json_extract(f.extracted,'$.awaitingOcr')=1 OR json_extract(f.extracted,'$.incomplete')=1 OR COALESCE(json_array_length(f.extracted,'$.pendingPages'),0)>0)";
 const size=sql.dialect==='postgres'?'(coalesce(f.bytes_size,0)+coalesce(octet_length(f.bytes),0))':'coalesce(length(f.bytes),0)';
 const open="t.mode='real' AND t.status NOT IN ('5','6') AND d.stage NOT IN ('Concluído','Cancelado','Em assinatura')";
 const initial=sql.dialect==='postgres'?"f.extracted::jsonb->'triageOnly'='true'::jsonb":"json_extract(f.extracted,'$.triageOnly')=1";
 const files=(await sql.all(`SELECT f.demand_id,f.created,f.name,f.extracted FROM processing_files f JOIN demands d ON d.id=f.demand_id JOIN glpi_tickets t ON t.external_id=d.glpi_id WHERE ${open} AND ${currentReadingFileSql('f','t.hash')} AND (${pending} OR ${initial}) AND ${size}>0`)).filter(f=>{
  const reading=JSON.parse(f.extracted);
  return reading.awaitingOcr||reading.incomplete||reading.pendingPages?.length||contractReadingScope(f.name,{extracted:f.extracted,byteLength:1}).needsWork;
 });
 const targets=await sql.all(`SELECT j.demand_id,j.updated AS created,p.result FROM reading_jobs j JOIN demands d ON d.id=j.demand_id JOIN glpi_tickets t ON t.external_id=d.glpi_id LEFT JOIN contract_processing p ON p.demand_id=j.demand_id AND p.ticket_hash=t.hash WHERE ${open} AND j.ticket_hash=t.hash AND j.state IN ('queued','retry','running','exhausted') AND j.last_error='ocr-worker:targeted-fields'`);
 // A queue reservation can outlive its targeted fields (e.g. only a partial
 // supporting PDF remains). Count actual current contract targets, not the tag.
 const ids=[...new Set(targets.map(j=>j.demand_id))];
 const candidates=ids.length?await sql.all(`SELECT f.demand_id,f.name,f.extracted FROM processing_files f JOIN demands d ON d.id=f.demand_id JOIN glpi_tickets t ON t.external_id=d.glpi_id WHERE ${currentReadingFileSql('f','t.hash')} AND f.demand_id IN (${ids.map(()=>'?').join(',')})`,...ids):[];
 const eligible=targets.filter(j=>{
  let comparisons:any[];try{comparisons=JSON.parse(j.result||'{}').comparisons||[];}catch{return false;}
  return candidates.some(f=>{
   if(f.demand_id!==j.demand_id)return false;
   let r:any;try{r=JSON.parse(f.extracted);}catch{return false;}
   return !r.problem&&!r.triageOnly&&isFilledContract(r.text||'',f.name)&&targetedReadingTargets(f.name,r,comparisons).length>0;
  });
 });
 return [...files.map(f=>({demand_id:f.demand_id,created:f.created,kind:'file'})),...eligible.map(j=>({demand_id:j.demand_id,created:j.created,kind:'targeted'}))];
}
/** Pending is not runnable: keep exhausted originals in the report, but do not
 * reinstall or invoke OCR again unless this reader revision has not tried them. */
export async function runnableOcrWork(sql:Sql,work:Awaited<ReturnType<typeof pendingOcrWork>>,version:string){
 const ids=[...new Set(work.map(w=>w.demand_id))];if(!ids.length)return [];
 const rows=await sql.all(`SELECT j.demand_id,j.state,s.value FROM reading_jobs j
 JOIN demands d ON d.id=j.demand_id JOIN glpi_tickets t ON t.external_id=d.glpi_id
 LEFT JOIN settings s ON s.key='readingRecovery:'||j.demand_id||':'||j.ticket_hash
 WHERE j.ticket_hash=t.hash AND j.demand_id IN (${ids.map(()=>'?').join(',')})`,...ids);
 const exhausted=new Set(rows.filter(r=>r.state==='exhausted'&&r.value&&JSON.parse(r.value).version===version).map(r=>r.demand_id));
 return work.filter(w=>!exhausted.has(w.demand_id));
}
export async function recordOcrMonitor(sql:Sql,event:'started'|'heartbeat'|'progress'|'completed'|'paused'|'failed',at=new Date().toISOString()){
 await sql.transaction(async()=>{
  const saved=await sql.one('SELECT value FROM settings WHERE key=?',monitorKey);
  const m:OcrMonitor=saved?JSON.parse(saved.value):{};
  m.lastHeartbeatAt=at;
  if(event==='started'){m.lastStartedAt=at;m.outcome='running';m.waitingSince??=at;}
  if(event==='progress')m.lastProgressAt=at;
  if(['completed','paused','failed'].includes(event)){m.lastFinishedAt=at;m.outcome=event as OcrMonitor['outcome'];}
  if(event==='completed'&&!(await pendingOcrWork(sql)).length)delete m.waitingSince;
  await sql.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',monitorKey,JSON.stringify(m));
 });
}
/** Operating minutes in Brasília, including the scheduled runs at 07:13–19:43 every day. */
export function ocrOperatingMinutes(since:number,now:number){
 if(!Number.isFinite(since)||since>=now)return 0;
 let minutes=0;
 const day=86400000,start=Math.max(Math.floor(since/day)*day,Math.floor(now/day)*day-7*day);
 for(let d=start;d<=now;d+=day)minutes+=Math.max(0,Math.min(now,d+(22*60+43)*60000)-Math.max(since,d+(10*60+13)*60000))/60000;
 return minutes;
}
export function ocrHealth(m:OcrMonitor,pending:number,paused:boolean,oldest:number,now=Date.now(),exhausted=false){
 const lastProgress=Date.parse(m.lastProgressAt||''),lastHeartbeat=Date.parse(m.lastHeartbeatAt||'');
 const base={pending,lastProgressAt:m.lastProgressAt||null,lastFinishedAt:m.lastFinishedAt||null};
 if(!pending)return {...base,state:'idle',message:'Nenhum arquivo ou releitura direcionada aguardando OCR neste acesso.'};
 if(exhausted)return {...base,state:'stalled',message:'A leitura automática atingiu o limite de tentativas sem concluir o conteúdo. Os originais e as páginas pendentes foram preservados. É necessária recuperação interna do arquivo; repetir sincronização não resolve esta pendência.'};
 if(paused)return {...base,state:'paused',message:'A leitura automática está pausada. A fila será retomada quando o administrador reativar a leitura.'};
 const minute=(now%86400000)/60000,inWindow=minute>=613&&minute<=1363;
 if(!inWindow&&m.outcome==='running'&&Number.isFinite(lastHeartbeat)&&now-lastHeartbeat<20*60000&&Number.isFinite(lastProgress)&&now-lastProgress<120*60000)return {...base,state:'waiting',message:'O leitor automático está em execução. Um lote atrasado pode continuar fora dos horários preferenciais; não é necessário reenviar arquivos.'};
 if(!inWindow)return {...base,state:'scheduled',message:'A fila aguarda o próximo período de leitura automática, das 07h13 às 19h43 de Brasília. Não é necessário reenviar arquivos.'};
 const waitingSince=Date.parse(m.waitingSince||'');
 const baseline=Number.isFinite(waitingSince)?Math.max(waitingSince,Number.isFinite(lastProgress)?lastProgress:waitingSince):oldest;
 const elapsed=ocrOperatingMinutes(baseline,now);
 if(m.outcome==='failed')return {...base,state:'stalled',message:'O leitor automático encontrou uma falha. Os arquivos foram preservados; o administrador deve verificar a última execução do leitor no GitHub.'};
 if(elapsed>=120)return {...base,state:'stalled',message:Number.isFinite(lastHeartbeat)&&now-lastHeartbeat<45*60000
  ?'A fila de OCR está há pelo menos 2 horas de operação sem avanço de leitura. O leitor executou, mas precisa de verificação pelo administrador. Os arquivos foram preservados.'
  :'Há documentos aguardando OCR há pelo menos 2 horas de operação sem avanço confirmado. O administrador deve verificar se o leitor está habilitado e se a última execução no GitHub terminou com sucesso.'};
 return {...base,state:'waiting',message:'Leitura automática programada. Os resultados serão atualizados quando os próximos lotes terminarem; não é necessário conferir a leitura agora nem reenviar arquivos.'};
}
export async function scopedOcrHealth(sql:Sql,authorizedIds:Set<string>,now=Date.now()){
 const work=(await pendingOcrWork(sql)).filter(w=>authorizedIds.has(w.demand_id));
 const saved=await sql.one('SELECT value FROM settings WHERE key=?',monitorKey);
 const paused=(await sql.one('SELECT value FROM settings WHERE key=?','documentReadingPaused'))?.value==='true';
 const dates=work.map(w=>typeof w.created==='number'||/^\d{12,}$/.test(String(w.created))?Number(w.created):Date.parse(w.created)).filter(Number.isFinite);
 const ids=[...new Set(work.map(w=>w.demand_id))];
 const blocked=ids.length?new Set((await sql.all(`SELECT j.demand_id FROM reading_jobs j JOIN demands d ON d.id=j.demand_id JOIN glpi_tickets t ON t.external_id=d.glpi_id WHERE j.ticket_hash=t.hash AND j.state='exhausted' AND j.demand_id IN (${ids.map(()=>'?').join(',')})`,...ids)).map(j=>j.demand_id)):new Set();
 return ocrHealth(saved?JSON.parse(saved.value):{},work.length,paused,dates.length?Math.min(...dates):now,now,ids.length>0&&ids.every(id=>blocked.has(id)));
}
