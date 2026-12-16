import {test} from 'node:test';import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';import {sqliteSql} from '../server/sql.js';
import {ocrHealth,ocrOperatingMinutes,pendingOcrWork,scopedOcrHealth,recordOcrMonitor} from '../server/ocr-health.js';
const at=(time:string)=>Date.parse('2026-12-09T'+time+'Z');
test('monitor diferencia atraso, heartbeat sem progresso, horário, pausa e fila vazia',()=>{
 const m={waitingSince:'2026-12-09T10:13:00Z',lastProgressAt:'2026-12-09T10:15:00Z',lastHeartbeatAt:'2026-12-09T13:00:00Z'};
 assert.equal(ocrHealth(m,4,false,at('10:00:00'),at('13:05:00')).state,'stalled');
 assert.equal(ocrHealth(m,4,false,at('10:00:00'),at('11:00:00')).state,'waiting');
 assert.equal(ocrHealth(m,4,false,at('10:00:00'),at('23:00:00')).state,'scheduled');
 assert.equal(ocrHealth(m,4,true,at('10:00:00'),at('13:05:00')).state,'paused');
 assert.equal(ocrHealth(m,0,false,at('10:00:00'),at('13:05:00')).state,'idle');
 assert.equal(ocrHealth({waitingSince:'2026-12-08T22:40:00Z',lastProgressAt:'2026-12-08T22:40:00Z'},4,false,0,at('10:30:00')).state,'waiting','a noite não conta como atraso de operação');
 assert.ok(ocrOperatingMinutes(at('10:13:00'),at('12:13:00'))===120);
});
test('monitor considera somente versões atuais, substituições e demandas autorizadas; heartbeat não altera avanço',async()=>{
 const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
 db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE demands(id TEXT PRIMARY KEY,glpi_id TEXT,stage TEXT);CREATE TABLE glpi_tickets(external_id TEXT,hash TEXT,status TEXT,mode TEXT);CREATE TABLE processing_files(demand_id TEXT,document_id TEXT,ticket_hash TEXT,extracted TEXT,bytes BLOB,bytes_size INTEGER,created TEXT,name TEXT);CREATE TABLE contract_processing(demand_id TEXT,ticket_hash TEXT,result TEXT);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,last_error TEXT,updated INTEGER)");
 try{
  for(const id of ['a','b','closed']){await sql.run('INSERT INTO demands VALUES(?,?,?)',id,id,'Recebido');await sql.run('INSERT INTO glpi_tickets VALUES(?,?,?,?)',id,'hash',id==='closed'?'6':'2','real');}
  for(const [id,hash,extracted] of [['a','hash','{"awaitingOcr":true}'],['a','hash:correction:1','{}'],['b','hash','{"incomplete":true}'],['closed','hash','{"awaitingOcr":true}']])await sql.run('INSERT INTO processing_files VALUES(?,?,?,?,?,?,?,?)',id,'7',hash,extracted,Buffer.from('synthetic'),0,'2026-12-09T10:00:00Z','Contrato.pdf');
  await sql.run("INSERT INTO reading_jobs VALUES('a','hash','queued','ocr-worker:targeted-fields',?)",at('10:00:00'));
  const work=await pendingOcrWork(sql);assert.deepEqual(work.map(w=>w.kind).sort(),['file']);
  await recordOcrMonitor(sql,'started','2026-12-09T10:15:00Z');assert.equal(JSON.parse((await sql.one("SELECT value FROM settings WHERE key='ocrMonitor:v1'")).value).lastProgressAt,undefined,'iniciar não significa avançar');await recordOcrMonitor(sql,'progress','2026-12-09T10:20:00Z');await recordOcrMonitor(sql,'heartbeat','2026-12-09T13:00:00Z');
  const h=await scopedOcrHealth(sql,new Set(['b']),at('13:00:00'));assert.equal(h.pending,1);assert.equal(h.lastProgressAt,'2026-12-09T10:20:00Z');assert.equal(h.state,'stalled');
  assert.equal((await scopedOcrHealth(sql,new Set(),at('13:00:00'))).pending,0);
 }finally{db.close();}
});

test('lote atrasado em execução fora da janela não é apresentado como parado',()=>{
 const now=Date.parse('2026-12-12T03:30:00Z');const h=ocrHealth({outcome:'running',lastHeartbeatAt:new Date(now-60000).toISOString(),lastProgressAt:new Date(now-120000).toISOString()},1,false,now-3600000,now);assert.equal(h.state,'waiting');assert.match(h.message,/em execução/);
});


test('identificação inicial inconclusiva aparece na fila; apoio identificado e versões antigas não entram',async()=>{
 const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
 db.exec("CREATE TABLE demands(id TEXT,glpi_id TEXT,stage TEXT);CREATE TABLE glpi_tickets(external_id TEXT,hash TEXT,status TEXT,mode TEXT);CREATE TABLE processing_files(demand_id TEXT,document_id TEXT,ticket_hash TEXT,extracted TEXT,bytes BLOB,bytes_size INTEGER,created TEXT,name TEXT);CREATE TABLE contract_processing(demand_id TEXT,ticket_hash TEXT,result TEXT);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,last_error TEXT,updated INTEGER)");
 try{
  for(const id of ['initial','support','closed','previous']){await sql.run('INSERT INTO demands VALUES(?,?,?)',id,id,'Recebido');await sql.run('INSERT INTO glpi_tickets VALUES(?,?,?,?)',id,'hash',id==='closed'?'6':'2','real');}
  for(const id of ['initial','support','closed','previous'])await sql.run('INSERT INTO processing_files VALUES(?,?,?,?,?,?,?,?)',id,'7',id==='previous'?'old-hash':'hash',JSON.stringify({triageOnly:true,text:id==='support'?'Comprovante de inscrição e de situação cadastral. Cadastro Nacional da Pessoa Jurídica.':'Documento recebido; identificação inconclusiva.',fields:{},pages:3}),Buffer.from('fixture'),0,'2026-12-14T12:00:00Z',id==='support'?'Cartão CNPJ.pdf':'anexo.pdf');
  const work=await pendingOcrWork(sql);assert.deepEqual(work.map(w=>w.demand_id),['initial']);assert.equal('extracted' in work[0],false,'texto documental não entra no monitor');
 }finally{db.close();}
});


test('tentativas esgotadas são informadas imediatamente sem prometer outro lote',()=>{
 const now=Date.parse('2026-12-15T23:00:00Z');
 const h=ocrHealth({outcome:'completed',lastProgressAt:new Date(now-60000).toISOString()},2,false,now-120000,now,true);
 assert.equal(h.pending,2);assert.equal(h.state,'stalled');assert.match(h.message,/limite de tentativas/);assert.match(h.message,/originais/);assert.doesNotMatch(h.message,/programada/);
});

test('monitor conta alvo contratual real e remove reserva antiga após a tentativa registrada',async()=>{
 const {savedPageEvidenceFixture}=await import('./reading-fixtures.js');
 const {targetedReadingTargets}=await import('../server/targeted-reading.js');
 const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
 db.exec("CREATE TABLE demands(id TEXT,glpi_id TEXT,stage TEXT);CREATE TABLE glpi_tickets(external_id TEXT,hash TEXT,status TEXT,mode TEXT);CREATE TABLE processing_files(demand_id TEXT,document_id TEXT,ticket_hash TEXT,extracted TEXT,bytes BLOB,bytes_size INTEGER,created TEXT,name TEXT);CREATE TABLE contract_processing(demand_id TEXT,ticket_hash TEXT,result TEXT);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,last_error TEXT,updated INTEGER)");
 try{
  await sql.run("INSERT INTO demands VALUES('d','1','Recebido')");await sql.run("INSERT INTO glpi_tickets VALUES('1','hash','2','real')");
  const reading={...savedPageEvidenceFixture(),pages:1,fieldOrigins:{remuneracao:[{page:1,value:'11,84%',excerpt:'Taxa de remuneração: 11,84%'}]}};
  const comparisons=[{field:'remuneracao',status:'review',source:'Contrato.pdf'}];
  await sql.run("INSERT INTO processing_files VALUES('d','7','hash',?,? ,0,'2026-12-15','Contrato.pdf')",JSON.stringify(reading),Buffer.from('fixture'));
  await sql.run("INSERT INTO contract_processing VALUES('d','hash',?)",JSON.stringify({comparisons}));
  await sql.run("INSERT INTO reading_jobs VALUES('d','hash','retry','ocr-worker:targeted-fields',0)");
  assert.deepEqual((await pendingOcrWork(sql)).map(w=>w.kind),['targeted']);
  const target=targetedReadingTargets('Contrato.pdf',reading,comparisons)[0];
  await sql.run("UPDATE processing_files SET extracted=?",JSON.stringify({...reading,targetedAttempts:[{signature:target.signature,outcome:'completed'}]}));
  assert.equal((await pendingOcrWork(sql)).length,0);
  assert.equal((await sql.one("SELECT state FROM reading_jobs")).state,'retry','a medição não altera a reserva nem o documento');
 }finally{db.close();}
});

test('arquivo esgotado continua pendente, mas não reinstala OCR sem mudança na revisão do leitor',async()=>{
 const {runnableOcrWork}=await import('../server/ocr-health.js');
 const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
 db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE demands(id TEXT,glpi_id TEXT);CREATE TABLE glpi_tickets(external_id TEXT,hash TEXT);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT)");
 try{
  await sql.run("INSERT INTO demands VALUES('d','7')");await sql.run("INSERT INTO glpi_tickets VALUES('7','hash')");await sql.run("INSERT INTO reading_jobs VALUES('d','hash','exhausted')");
  const work=[{demand_id:'d',created:'2026-12-15',kind:'file'}];
  assert.equal((await runnableOcrWork(sql,work,'new-reader')).length,1,'leitor novo pode recuperar legado uma vez');
  await sql.run("INSERT INTO settings VALUES('readingRecovery:d:hash',?)",JSON.stringify({version:'new-reader'}));
  assert.equal((await runnableOcrWork(sql,work,'new-reader')).length,0);assert.equal(work.length,1,'pendência não desaparece do relatório');
  assert.equal((await runnableOcrWork(sql,work,'next-reader')).length,1);
  await sql.run("UPDATE reading_jobs SET state='queued'");assert.equal((await runnableOcrWork(sql,work,'new-reader')).length,1,'substituição ou retomada explícita continua elegível');
 }finally{db.close();}
});
