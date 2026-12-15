import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {sqliteSql} from '../server/sql.js';import {durablePageCoverage} from '../server/reading-cache-progress.js';import {ReadingJobQueue} from '../server/reading-job-queue.js';
const a='a'.repeat(64),b='b'.repeat(64);
const valid={version:4,text:'Texto de página sintética',fields:{},problem:'',method:'OCR de página PDF',needsReview:true};
function fixture(){const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE reading_pages(original_hash TEXT,reader_fingerprint TEXT,page INTEGER,reading TEXT,created TEXT);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,attempts INTEGER NOT NULL DEFAULT 0,available_at INTEGER,owner TEXT,updated INTEGER,last_error TEXT NOT NULL DEFAULT \'\',progress INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(demand_id,ticket_hash))');return db;}
test('progresso conta páginas úteis únicas do original, sem contar falhas, versões antigas ou originais alheios',async()=>{
 const db=fixture(),sql=sqliteSql(db),put=(hash:string,page:number,r:any)=>db.prepare('INSERT INTO reading_pages VALUES(?,?,?,?,?)').run(hash,'reader',page,JSON.stringify(r),'2026-12-15');
 try{
  put(a,1,valid);put(a,1,valid);put(a,2,{...valid,incomplete:true,pageAttempt:{attempts:3}});
  put(a,3,{...valid,text:'',method:'Página PDF em branco — verificada por renderização integral'});put(a,4,{...valid,version:3});put(b,5,valid);
  assert.equal(await durablePageCoverage(sql,[a,a],4),2);assert.equal(await durablePageCoverage(sql,[b],4),1);assert.equal(await durablePageCoverage(sql,["' OR 1=1"],4),0);
  assert.equal(db.prepare('SELECT count(*) n FROM reading_pages').get()!.n,6,'a medição não altera nem apaga tentativas');
 }finally{db.close();}
});
test('ganho no cache mantém a retomada limitada mesmo sem mudar a extração consolidada',async()=>{
 const db=fixture(),sql=sqliteSql(db);let clock=1000;const queue=new ReadingJobQueue(db,()=>clock);
 try{
  await queue.enqueue('d','h');const job=await queue.claim();assert.ok(job);
  const before=await durablePageCoverage(sql,[a],4);
  db.prepare('INSERT INTO reading_pages VALUES(?,?,?,?,?)').run(a,'reader',1,JSON.stringify(valid),'2026-12-15');
  const after=await durablePageCoverage(sql,[a],4);assert.ok(after>before);
  await queue.finish(job,'retry','páginas restantes',after);
  const state=db.prepare("SELECT state,attempts,available_at FROM reading_jobs WHERE demand_id='d'").get()!;
  assert.equal(state.state,'retry');assert.equal(state.attempts,0);assert.equal(state.available_at,clock);
  clock++;const second=await queue.claim();assert.ok(second);
  await queue.finish(second,'retry','sem página nova',after);
  assert.equal(db.prepare("SELECT attempts FROM reading_jobs WHERE demand_id='d'").get()!.attempts,1,'sem ganho real a tentativa continua sujeita ao limite normal');
 }finally{db.close();}
});
