import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {ReadingJobQueue} from '../server/reading-job-queue.js';

test('API não encerra nem consome tarefa entregue ao OCR, inclusive após retry e interrupção',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,extracted TEXT,document_id TEXT NOT NULL DEFAULT 7)');
 db.prepare('INSERT INTO processing_files(demand_id,ticket_hash,extracted) VALUES(?,?,?)').run('ocr','hash',JSON.stringify({awaitingOcr:true}));
 let time=1000;const api=new ReadingJobQueue(db,()=>time,60000),worker=new ReadingJobQueue(db,()=>time,60000);
 try{
  await worker.enqueue('ocr','hash',false,true,true);
  await api.settleIdle('ocr','hash');assert.equal(await api.claim(false,true),undefined);
  let job=(await worker.claim(true))!;assert.equal(job.demand_id,'ocr');
  await worker.finish(job,'retry','Orçamento da rodada esgotado',undefined,true);time+=10*60000;
  await api.settleIdle('ocr','hash');assert.equal(await api.claim(false,true),undefined);
  job=(await worker.claim(true))!;time+=60001;await api.recoverStale();
  assert.equal(await api.claim(false,true),undefined,'retomada preserva destino OCR');
  const resumed=(await worker.claim(true))!;assert.equal(resumed.demand_id,'ocr');
  await worker.finish(resumed,'done');
  // New digital work explicitly queued by the scanner is allowed back on the API.
  await api.enqueue('ocr','hash',false,true,false);
  assert.equal((await api.claim(false,true))?.demand_id,'ocr');
 }finally{db.close();}
});

test('worker OCR assume leitura parcial antiga da versão atual sem consumir arquivos digitais completos',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,extracted TEXT,document_id TEXT NOT NULL DEFAULT 7)');
 try{
  const q=new ReadingJobQueue(db,()=>100);
  for(const id of ['a-completo','b-versao-antiga','c-parcial','d-aguardando'])await q.enqueue(id,'atual');
  const insert=db.prepare('INSERT INTO processing_files(demand_id,ticket_hash,extracted) VALUES(?,?,?)');
  insert.run('a-completo','atual',JSON.stringify({text:'Digital completo'}));
  insert.run('b-versao-antiga','antigo',JSON.stringify({incomplete:true}));
  insert.run('c-parcial','atual',JSON.stringify({incomplete:true,completedPages:[2],pendingPages:[1]}));
  insert.run('d-aguardando','atual',JSON.stringify({awaitingOcr:true}));
  db.exec("UPDATE processing_files SET document_id='7'");
  const partial=(await q.claim(true))!;assert.equal(partial.demand_id,'c-parcial');await q.finish(partial,'done');
  const marked=(await q.claim(true))!;assert.equal(marked.demand_id,'d-aguardando');await q.finish(marked,'done');
  assert.equal(await q.claim(true),undefined);
 }finally{db.close();}
});
test('fila é persistente, exclusiva e retoma trabalho interrompido sem gastar tentativa',async ()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 try{
  let time=100;const q=new ReadingJobQueue(db,()=>time);
  await q.enqueue('a','hash');await q.enqueue('a','hash');await q.enqueue('b','hash');
  const first=(await q.claim())!;assert.equal(first.demand_id,'a');assert.equal(first.attempts,1);assert.equal(await q.claim(),undefined);
  const restarted=new ReadingJobQueue(db,()=>time);const resumed=(await restarted.claim())!;
  assert.equal(resumed.demand_id,'a');assert.equal(resumed.attempts,1);
  await q.finish(first,'done');assert.equal(await restarted.claim(),undefined,'antigo dono não conclui trabalho retomado');
  await restarted.finish(resumed,'retry','temporário');
  const second=(await restarted.claim())!;assert.equal(second.demand_id,'b');await restarted.finish(second,'done');
  assert.equal(await restarted.claim(),undefined);time+=10*60000;
  const retry=(await restarted.claim())!;assert.equal(retry.attempts,2);await restarted.finish(retry,'retry');
  time+=20*60000;const last=(await restarted.claim())!;assert.equal(last.attempts,3);await restarted.finish(last,'retry');
  time+=60*60000;await q.enqueue('a','hash');assert.equal(await restarted.claim(),undefined,'não repete indefinidamente');
  await q.enqueue('a','new-hash');assert.equal((await restarted.claim())?.ticket_hash,'new-hash');
 }finally{db.close();}
});
test('progresso real permite continuar PDF longo, mas repetir o mesmo progresso esgota tentativas',async ()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 try{
  let time=0;const q=new ReadingJobQueue(db,()=>time);await q.enqueue('pdf','hash');
  let job=(await q.claim())!;await q.finish(job,'retry','',4);time+=10*60000;
  job=(await q.claim())!;assert.equal(job.attempts,1);assert.equal(job.progress,4);await q.finish(job,'retry','',8);time+=10*60000;
  for(let i=1;i<=3;i++){job=(await q.claim())!;assert.equal(job.attempts,i);await q.finish(job,'retry','',8);time+=40*60000;}
  assert.equal(await q.claim(),undefined);
 }finally{db.close();}
});

test('trabalho concluído só reabre explicitamente para uma nova releitura direcionada',async ()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 try{
  const q=new ReadingJobQueue(db);await q.enqueue('a','hash');await q.finish((await q.claim())!,'done');
  await q.enqueue('a','hash');assert.equal(await q.claim(),undefined);
  await q.enqueue('a','hash',true);const target=(await q.claim())!;
  assert.equal(target.last_error,'targeted-fields');assert.equal(target.attempts,1);
  await q.finish(target,'done');await q.enqueue('a','hash');assert.equal(await q.claim(),undefined);
 }finally{db.close();}
});

 test('releitura direcionada sem páginas pendentes fica reservada ao worker e mantém limite de tentativas',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,extracted TEXT,document_id TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000);
 try{
  await q.enqueue('target','hash',true,false,true,true);
  await q.settleIdle('target','hash');assert.equal(await q.claim(false,true),undefined);
  for(let i=1;i<=3;i++){
   const j=(await q.claim(true))!;assert.equal(j.attempts,i);assert.equal(j.last_error,'ocr-worker:targeted-fields');
   await q.finish(j,'retry','targeted-fields');time+=40*60000;
   await q.enqueue('target','hash',true,false,true,true);
  }
  assert.equal(await q.claim(true),undefined,'scanner não reabre tarefa esgotada a cada ciclo');
  assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  await q.enqueue('target','hash',true,false,true,true,true);assert.ok(await q.claim(true),'uma nova correção reabre a leitura imediatamente');
 }finally{db.close();}
 });

 test('após concluir páginas, o worker conserva a reserva de campos que ainda precisam de releitura',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 db.prepare('INSERT INTO processing_files VALUES(?,?,?,?)').run('d','hash','7','{"incomplete":true}');
 let time=0;const q=new ReadingJobQueue(db,()=>time,60000);
 try{await q.enqueue('d','hash',false,true,true);const j=(await q.claim(true))!;db.exec("UPDATE processing_files SET extracted='{}'");await q.finish(j,'retry','targeted-fields');time+=600000;assert.equal((await q.claim(true))?.last_error,'ocr-worker:targeted-fields');}finally{db.close();}
 });

test('reserva esgotada só encerra após confirmar ausência de alvos e de arquivos pendentes',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000);
 try{
  await q.enqueue('d','hash',true,false,true,true);
  for(let i=0;i<3;i++){const job=(await q.claim(true))!;await q.finish(job,'retry','targeted-fields');time+=40*60000;}
  await q.settleIdle('d','hash',false);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  db.prepare('INSERT INTO processing_files VALUES(?,?,?,?)').run('d','hash','7','{"incomplete":true}');
  await q.settleIdle('d','hash',true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  db.prepare('UPDATE processing_files SET extracted=?').run('{"incomplete":false}');
  await q.settleIdle('d','hash',true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'done');
 }finally{db.close();}
});

test('progresso de páginas permite continuação no mesmo lote; repetição sem avanço mantém espera',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000);
 try{
  await q.enqueue('d','hash');const first=(await q.claim())!;await q.finish(first,'retry','paginas pendentes',4);
  const continued=(await q.claim())!;assert.ok(continued,'não espera dez minutos quando páginas novas foram salvas');assert.equal(continued.attempts,1);assert.equal(continued.progress,4);
  await q.finish(continued,'retry','sem avanço',4);assert.equal(await q.claim(),undefined,'sem progresso conserva o backoff');
  time+=600001;assert.ok(await q.claim());
 }finally{db.close();}
});

test('nova revisão do leitor retoma falha antiga uma vez e preserva o histórico e o limite',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const old=new ReadingJobQueue(db,()=>time,60000);
 try{
  await old.enqueue('d','hash',true,false,true,true);
  for(let i=0;i<3;i++){const job=(await old.claim(true))!;await old.finish(job,'retry','targeted-fields');time+=40*60000;}
  const next=new ReadingJobQueue(db,()=>time,60000,'reader-new');await next.enqueue('d','hash',true,false,true,true);
  assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'queued');
  const audit=JSON.parse((db.prepare('SELECT value FROM settings').get() as any).value);assert.equal(audit.previous[0].attempts,3);assert.equal(audit.previous[0].state,'exhausted');
  for(let i=0;i<3;i++){const job=(await next.claim(true))!;await next.finish(job,'retry','targeted-fields');time+=40*60000;await next.enqueue('d','hash',true,false,true,true);}
  const restarted=new ReadingJobQueue(db,()=>time,60000,'reader-new');await restarted.enqueue('d','hash',true,false,true,true);assert.equal(await restarted.claim(true),undefined,'reiniciar o mesmo leitor não zera tentativas');
 }finally{db.close();}
});
test('nova revisão não retoma tarefa enquanto outro worker ainda a possui',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 const q=new ReadingJobQueue(db,()=>1000,60000);
 try{await q.enqueue('d','hash',true,false,true,true);await q.claim(true);const newer=new ReadingJobQueue(db,()=>1000,60000,'new');await newer.enqueue('d','hash',true,false,true,true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'running');assert.equal((db.prepare('SELECT COUNT(*) AS n FROM settings').get() as any).n,0);}finally{db.close();}
});


test('falha antiga só encerra com recuperação verificada, preservando tentativas e motivo no histórico',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000);
 try{
  await q.enqueue('legacy','hash');
  for(let i=0;i<3;i++){const job=(await q.claim())!;await q.finish(job,'retry','arquivo sem texto na tentativa antiga');time+=40*60000;}
  await q.settleIdle('legacy','hash');assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  db.prepare('INSERT INTO processing_files VALUES(?,?,?,?)').run('legacy','hash','7','{"pendingPages":[2]}');
  await q.settleIdle('legacy','hash',true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  assert.equal((db.prepare('SELECT count(*) n FROM settings').get() as any).n,0);
  db.prepare('UPDATE processing_files SET extracted=?').run('{"text":"Contrato integralmente recuperado","pendingPages":[]}');
  await q.settleIdle('legacy','hash',true);
  const job=db.prepare('SELECT * FROM reading_jobs').get() as any;assert.equal(job.state,'done');assert.equal(job.attempts,3);assert.equal(job.last_error,'');
  const archived=JSON.parse((db.prepare('SELECT value FROM settings').get() as any).value);assert.equal(archived.previous.state,'exhausted');assert.equal(archived.previous.attempts,3);assert.equal(archived.previous.last_error,'arquivo sem texto na tentativa antiga');
  await q.settleIdle('legacy','hash',true);assert.equal((db.prepare('SELECT count(*) n FROM settings').get() as any).n,1,'reconciliar novamente não duplica o histórico');
 }finally{db.close();}
});

test('reconciliação não toma tarefa em execução nem descarta pendência da correção vigente',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 const q=new ReadingJobQueue(db,()=>1000,60000);
 try{await q.enqueue('d','hash');const job=(await q.claim())!;await q.settleIdle('d','hash',true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'running');
  await q.finish(job,'retry');db.prepare('INSERT INTO processing_files VALUES(?,?,?,?)').run('d','hash:correction:1','7','{"awaitingOcr":true}');
  await q.settleIdle('d','hash',true);assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'retry');
 }finally{db.close();}
});


test('identificação inicial esgotada é entregue ao worker uma vez com histórico preservado',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000);
 try{
  await q.enqueue('initial','hash');for(let i=0;i<3;i++){const j=(await q.claim())!;await q.finish(j,'retry','identificação sem campos');time+=40*60000;}
  db.prepare('INSERT INTO processing_files VALUES(?,?,?,?)').run('initial','hash','7','{"triageOnly":true,"text":"Identificação inicial"}');
  await q.enqueue('initial','hash',false,true,true);const archive=JSON.parse((db.prepare('SELECT value FROM settings').get() as any).value);assert.equal(archive.previous.attempts,3);assert.equal(archive.previous.last_error,'identificação sem campos');assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'queued');
  assert.equal(await q.claim(false,true),undefined,'API não consome a reserva');const job=(await q.claim(true))!;assert.equal(job.demand_id,'initial');assert.equal(job.attempts,1);await q.finish(job,'retry','sem avanço');
  await q.enqueue('initial','hash',false,true,true);assert.equal((db.prepare('SELECT attempts FROM reading_jobs').get() as any).attempts,1);assert.equal((db.prepare('SELECT count(*) n FROM settings').get() as any).n,1);
 }finally{db.close();}
});


test('OCR esgotado não reabre no dia seguinte sem nova versão; substituição explícita pode retomar',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000,'',60000);
 try{
  await q.enqueue('finite','hash',false,true,true,true);
  for(let i=0;i<3;i++){const job=(await q.claim(true))!;assert.ok(job);await q.finish(job,'retry','targeted-fields');time+=300000;}
  time+=2*86400000;await q.enqueue('finite','hash',true,true,true,true);
  assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'exhausted');
  assert.equal(await q.claim(true),undefined);
  await q.enqueue('finite','hash',true,true,true,true,true);
  assert.equal((db.prepare('SELECT state FROM reading_jobs').get() as any).state,'queued');
 }finally{db.close();}
});

test('espera de OCR usa apenas jobs elegíveis e não ocupa tarefa de outro worker',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(readFileSync('migrations/017.sql','utf8'));db.exec(readFileSync('migrations/018.sql','utf8'));
 db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(demand_id TEXT,ticket_hash TEXT,document_id TEXT,extracted TEXT)');
 let time=1000;const q=new ReadingJobQueue(db,()=>time,60000,'',60000);
 try{
  await q.enqueue('ocr','hash',true,false,true,true);const j=(await q.claim(true))!;
  assert.equal(await q.nextDeferredAt(),null);await q.finish(j,'retry','targeted-fields');
  assert.equal(await q.nextDeferredAt(),61000);time=61000;assert.ok(await q.claim(true));
  assert.equal(await q.nextDeferredAt(),null);
 }finally{db.close();}
});
