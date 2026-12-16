import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {sqliteSql,type Sql} from './sql.js';
import {currentReadingFileSql} from './current-reading-file.js';

type Job={demand_id:string;ticket_hash:string;attempts:number;progress:number;last_error?:string};
const ocrOwner='ocr-worker:';
const awaitingOcrSql=(dialect:string)=>dialect==='postgres'
 ? "(f.extracted::jsonb->'awaitingOcr'='true'::jsonb OR f.extracted::jsonb->'incomplete'='true'::jsonb OR COALESCE(jsonb_array_length(f.extracted::jsonb->'pendingPages'),0)>0)"
 : "(json_extract(f.extracted,'$.awaitingOcr')=1 OR json_extract(f.extracted,'$.incomplete')=1 OR COALESCE(json_array_length(f.extracted,'$.pendingPages'),0)>0)";

/** Durable demand queue. The backend instance lease guarantees one API owner per database;
 * on PostgreSQL an advisory lock also serializes claims between processes. */
export class ReadingJobQueue {
 private owner=randomUUID();
 private sql:Sql;
 private ready:Promise<unknown>;
 /** staleAfterMs: a running job is taken back only after this long without progress. 0 (one long-lived
  * process) resumes every running job at once; serverless instances overlap and must wait. */
 constructor(db:DatabaseSync|Sql,private time=()=>Date.now(),private staleAfterMs=0,private recoveryVersion='',private retryDelayMs=10*60000) {
  this.sql=db instanceof DatabaseSync?sqliteSql(db):db;
  // A failed recovery must not reject every later call: runReadingCycle recovers again on each pass.
  this.ready=this.recoverStale().catch(error=>console.error('Retomada da fila de leitura falhou:',error?.message||error));
 }
 /** An interrupted attempt resumes with its saved page cache instead of consuming a retry. */
 recoverStale() {
  const at=this.time();
  return this.sql.run("UPDATE reading_jobs SET state='queued',attempts=max(0,attempts-1),owner=NULL,available_at=?,updated=?,last_error=CASE WHEN last_error IN('targeted-fields','ocr-worker:targeted-fields') THEN last_error WHEN last_error LIKE 'ocr-worker:%' THEN 'ocr-worker:Processamento interrompido; retomada pendente' ELSE 'Processamento interrompido; retomada pendente' END WHERE state='running' AND updated<=?",at,at,at-this.staleAfterMs);
 }
 private async serialized<T>(work:()=>Promise<T>){
  await this.ready;
  return this.sql.transaction(async()=>{
   if(this.sql.dialect==='postgres')await this.sql.one("SELECT pg_advisory_xact_lock(hashtext(current_schema() || '.kedu_reading_queue')::bigint)");
   return work();
  });
 }
 /** Digital failures can reopen daily. Exhausted OCR needs a replacement, explicit action or new reader revision. */
 enqueue(demand:string,hash:string,reopenCompleted=false,reopenFailed=false,deferredOcr=false,targetedOcr=false,replacement=false) {
  const at=this.time();
  return this.serialized(async()=>{
   await this.sql.run("UPDATE reading_jobs SET state='superseded',updated=? WHERE demand_id=? AND ticket_hash<>? AND state IN('queued','retry')",at,demand,hash);
   await this.sql.run("INSERT OR IGNORE INTO reading_jobs(demand_id,ticket_hash,state,available_at,updated) VALUES(?,?,'queued',?,?)",demand,hash,at,at);
   if(deferredOcr){
    const legacy=await this.sql.one("SELECT state,attempts,progress,last_error,updated FROM reading_jobs WHERE demand_id=? AND ticket_hash=? AND state='exhausted' AND last_error NOT LIKE 'ocr-worker:%'",demand,hash);
    if(legacy)await this.sql.run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)','readingHandoff:'+demand+':'+hash+':'+legacy.updated,JSON.stringify({ticketHash:hash,previous:legacy,handedOffAt:new Date(at).toISOString(),reason:'handoff_to_ocr_worker'}));
   }
   // A new reader may retry old failures once; repeated scans keep the normal limit.
   // Only the OCR worker supplies a revision, and only eligible work reaches enqueue.
   if(this.recoveryVersion&&deferredOcr&&(reopenFailed||targetedOcr)){
    const key='readingRecovery:'+demand+':'+hash;
    const row=await this.sql.one('SELECT value FROM settings WHERE key=?',key);
    const saved=row?JSON.parse(row.value):{};
    if(saved.version!==this.recoveryVersion){
     const job=await this.sql.one('SELECT state,attempts,progress,last_error FROM reading_jobs WHERE demand_id=? AND ticket_hash=?',demand,hash);
     if(job?.state!=='running'){
      const previous=[...(Array.isArray(saved.previous)?saved.previous:[]),{version:saved.version||'legacy',state:job?.state,attempts:Number(job?.attempts||0),progress:Number(job?.progress||0),lastError:job?.last_error||'',at}].slice(-4);
      await this.sql.run("UPDATE reading_jobs SET state='queued',attempts=0,available_at=?,updated=? WHERE demand_id=? AND ticket_hash=? AND state IN('queued','retry','exhausted')",at,at,demand,hash);
      await this.sql.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify({version:this.recoveryVersion,previous}));
     }
    }
   }
   if(reopenCompleted)await this.sql.run("UPDATE reading_jobs SET state='queued',attempts=0,available_at=?,updated=?,last_error='targeted-fields' WHERE demand_id=? AND ticket_hash=? AND (state='done' OR (state='exhausted' AND (?=0 OR last_error NOT LIKE 'ocr-worker:%')))",at,at,demand,hash,targetedOcr&&!replacement?1:0);
   if(reopenFailed)await this.sql.run("UPDATE reading_jobs SET state='queued',attempts=0,available_at=?,updated=?,last_error='' WHERE demand_id=? AND ticket_hash=? AND (state='done' OR (state='exhausted' AND updated<=? AND last_error NOT LIKE 'ocr-worker:%'))",at,at,demand,hash,at-24*3600000);
   // A hosted API cannot perform OCR. Keep the handoff across scans and retries;
   // real digital work may explicitly reclaim a mixed demand for the API.
   // A legacy API attempt is not an OCR attempt. Hand it over once without waiting a day;
   // failures already owned by OCR retain the bounded retry/cooldown policy.

   if(deferredOcr)await this.sql.run("UPDATE reading_jobs SET state='queued',attempts=0,available_at=?,updated=? WHERE demand_id=? AND ticket_hash=? AND state='exhausted' AND last_error NOT LIKE 'ocr-worker:%'",at,at,demand,hash);
   if(deferredOcr)await this.sql.run("UPDATE reading_jobs SET last_error=? || last_error WHERE demand_id=? AND ticket_hash=? AND state IN('queued','retry') AND last_error NOT LIKE 'ocr-worker:%'",ocrOwner,demand,hash);
   if(deferredOcr&&targetedOcr)await this.sql.run("UPDATE reading_jobs SET last_error='ocr-worker:targeted-fields' WHERE demand_id=? AND ticket_hash=? AND state IN('queued','retry')",demand,hash);
   if(!deferredOcr)await this.sql.run("UPDATE reading_jobs SET last_error=substr(last_error,12) WHERE demand_id=? AND ticket_hash=? AND state IN('queued','retry') AND last_error LIKE 'ocr-worker:%'",demand,hash);
  });
 }
 async settleIdle(demand:string,hash:string,targetedResolved=false){
  // Serialize with enqueue/claim so a new correction cannot lose its OCR reservation.
  return this.serialized(async()=>{
   const previous=await this.sql.one('SELECT state,attempts,progress,last_error,updated FROM reading_jobs WHERE demand_id=? AND ticket_hash=?',demand,hash);
   const at=this.time();
   const result=await this.sql.run(`UPDATE reading_jobs AS j SET state='done',owner=NULL,updated=?,last_error='' WHERE demand_id=? AND ticket_hash=? AND (state IN('queued','retry') OR (state='exhausted' AND ?=1))
    AND (last_error NOT IN('targeted-fields','ocr-worker:targeted-fields') OR ?=1)
    AND NOT EXISTS(SELECT 1 FROM processing_files f WHERE f.demand_id=j.demand_id AND ${currentReadingFileSql()} AND ${awaitingOcrSql(this.sql.dialect)})`,at,demand,hash,targetedResolved?1:0,targetedResolved?1:0);
   if(result.changes&&previous?.state==='exhausted')await this.sql.run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)',
    'readingSettlement:'+demand+':'+hash+':'+previous.updated,JSON.stringify({ticketHash:hash,previous,resolvedAt:new Date(at).toISOString(),reason:'no_remaining_recovery'}));
   return result;
  });
 }
 claim(deferredOcrOnly=false,apiOnly=false):Promise<Job|undefined> {
  const at=this.time();
  const awaitingOcr=awaitingOcrSql(this.sql.dialect);
  const initial=this.sql.dialect==='postgres'?"f.extracted::jsonb->'triageOnly'='true'::jsonb":"json_extract(f.extracted,'$.triageOnly')=1";
  const scope=deferredOcrOnly
   ? `AND (j.last_error='ocr-worker:targeted-fields' OR EXISTS(SELECT 1 FROM processing_files f WHERE f.demand_id=j.demand_id AND ${currentReadingFileSql()} AND (${awaitingOcr} OR ${initial})))`
   : '';
  return this.serialized(()=>this.sql.one(`UPDATE reading_jobs SET state='running',owner=?,attempts=attempts+1,updated=?
   WHERE (demand_id,ticket_hash)=(SELECT j.demand_id,j.ticket_hash FROM reading_jobs j
   WHERE j.state IN('queued','retry') AND j.available_at<=? ${scope} ${apiOnly?"AND j.last_error NOT LIKE 'ocr-worker:%'":''} ORDER BY j.available_at,j.demand_id LIMIT 1)
   AND state IN('queued','retry') AND NOT EXISTS(SELECT 1 FROM reading_jobs WHERE state='running') RETURNING *`,this.owner,at,at));
 }
 /** Earliest eligible deferred job; never wait while another worker owns a job. */
 async nextDeferredAt(){
  await this.ready;
  const pending=awaitingOcrSql(this.sql.dialect);
  const initial=this.sql.dialect==='postgres'?"f.extracted::jsonb->'triageOnly'='true'::jsonb":"json_extract(f.extracted,'$.triageOnly')=1";
  const row=await this.sql.one(`SELECT MIN(j.available_at) AS due FROM reading_jobs j WHERE j.state IN('queued','retry')
   AND NOT EXISTS(SELECT 1 FROM reading_jobs WHERE state='running')
   AND (j.last_error='ocr-worker:targeted-fields' OR EXISTS(SELECT 1 FROM processing_files f WHERE f.demand_id=j.demand_id AND ${currentReadingFileSql()} AND (${pending} OR ${initial})))`);
  return row?.due==null?null:Number(row.due);
 }
 /** temporary: the machine, not the file, prevented the reading (low memory, reader unavailable).
  * Such an attempt is retried later without counting towards exhaustion. */
 async finish(job:{demand_id:string;ticket_hash:string;attempts:number;progress?:number;last_error?:string},outcome:'done'|'retry'|'superseded',reason='',progress?:number,temporary=false) {
  await this.ready;
  if(outcome==='retry'&&['targeted-fields','ocr-worker:targeted-fields'].includes(job.last_error||''))reason='targeted-fields';
  if(job.last_error?.startsWith(ocrOwner))reason=ocrOwner+reason;
  const advanced=progress!==undefined&&progress>(job.progress||0),attempts=advanced?0:temporary&&outcome==='retry'?Math.max(0,job.attempts-1):job.attempts;
  const state=outcome==='retry'&&attempts>=3?'exhausted':outcome;
  const at=this.time(),due=advanced?at:at+this.retryDelayMs*2**Math.max(0,attempts-1);
  await this.sql.run("UPDATE reading_jobs SET state=?,attempts=?,progress=max(progress,?),available_at=?,owner=NULL,updated=?,last_error=? WHERE demand_id=? AND ticket_hash=? AND owner=? AND state='running'",state,attempts,progress||0,due,at,reason.slice(0,1000),job.demand_id,job.ticket_hash,this.owner);
 }
}
