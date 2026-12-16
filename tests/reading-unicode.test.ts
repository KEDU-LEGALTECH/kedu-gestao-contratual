import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {sqliteSql} from '../server/sql.js';
import {compatibleReadingJson,readingJson} from '../server/reading-unicode.js';
import {recoverReadingUnicode} from '../server/reading-unicode-recovery.js';
import {pendingOcrWork} from '../server/ocr-health.js';
import {saveReadingPage} from '../server/pdf-page-recovery.js';
import postgres from 'postgres';
import {postgresSql} from '../server/sql.js';
import {normalizeValue} from '../server/processing-extract.js';
const hash=(s:Uint8Array|string)=>createHash('sha256').update(s).digest('hex');

test('Unicode de metadados preserva acentos, emoji, escapes literais e separação de dígitos',()=>{
  const valid=' { "text": "Razão social 😀", "literal": "\\\\u0000", "fields": {} } ';
  assert.equal(compatibleReadingJson(valid),valid,'JSON saudável permanece byte a byte igual');
  const value={text:'CONTRATO\0de prestação',fields:{conta:['12\u000034'],razaoSocial:['Escola \ud800 Ltda']},fieldOrigins:{conta:[{page:2,excerpt:'12\u000034'}]},pendingPages:[3],triageOnly:true,needsReview:true};
  const normalized=JSON.parse(readingJson(value));
  assert.equal(normalized.text,'CONTRATO�de prestação');
  assert.equal(normalized.fields.conta[0],'12�34','não apagar o separador e fabricar um número');
  assert.equal(normalizeValue('cnpj','11.444.777/0001-�61'),'','a normalização não pode apagar a dúvida e aprovar o identificador');
  assert.equal(normalizeValue('conta',normalized.fields.conta[0]),'');
  assert.equal(normalizeValue('razaoSocial','Escola � Ltda'),'');
  assert.equal(normalized.fields.razaoSocial[0],'Escola � Ltda');
  assert.deepEqual(normalized.pendingPages,[3]);assert.equal(normalized.triageOnly,true);assert.equal(normalized.needsReview,true);
  assert.equal(value.text,'CONTRATO\0de prestação','objeto de origem permanece intacto');
  assert.equal(compatibleReadingJson('{"x":"\\ud83d\\ude00"}'),'{"x":"\\ud83d\\ude00"}');
  assert.throws(()=>compatibleReadingJson('{"a\\u0000":1,"a�":2}'),/Chaves/);
});

test('recuperação arquiva JSON exato, preserva originais e fila, e não transfere aprovações',async()=>{
  const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE demands(id TEXT,glpi_id TEXT,stage TEXT);CREATE TABLE glpi_tickets(external_id TEXT,hash TEXT,status TEXT,mode TEXT);CREATE TABLE processing_files(id TEXT PRIMARY KEY,demand_id TEXT,document_id TEXT,ticket_hash TEXT,name TEXT,extracted TEXT,bytes BLOB,bytes_size INTEGER,created TEXT);CREATE TABLE reading_pages(original_hash TEXT,reader_fingerprint TEXT,page INTEGER,reading TEXT,created TEXT,PRIMARY KEY(original_hash,reader_fingerprint,page));CREATE TABLE contract_processing(demand_id TEXT PRIMARY KEY,ticket_hash TEXT,result TEXT,revision INTEGER);CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,last_error TEXT,updated INTEGER);CREATE TABLE processing_field_reviews(file_id TEXT,extraction_hash TEXT,field TEXT)");
  const original=Buffer.from('Documento sintético\0original'),reading=JSON.stringify({text:'CONTRATO\0 DE SERVIÇOS',fields:{},triageOnly:true,pages:3}),review=hash(reading);
  try{
    await sql.run("INSERT INTO demands VALUES('d','7','Recebido')");await sql.run("INSERT INTO glpi_tickets VALUES('7','hash','2','real')");
    await sql.run('INSERT INTO processing_files VALUES(?,?,?,?,?,?,?,?,?)','f','d','1','hash','Contrato.pdf',reading,original,original.length,'2026-12-14T19:00:00Z');
    await sql.run("INSERT INTO contract_processing VALUES('d','hash',?,4)",JSON.stringify({fingerprint:'before',issues:[{message:'Trecho\0pendente'}]}));
    await sql.run("INSERT INTO reading_jobs VALUES('d','hash','retry','ocr-worker:partial',1)");
    await sql.run("INSERT INTO processing_field_reviews VALUES('f',?,'cnpj')",review);
    await sql.run('INSERT INTO reading_pages VALUES(?,?,?,?,?)','original','reader',1,JSON.stringify({text:'Página\0 lida',fields:{},version:4,problem:''}),'2026-12-14T19:00:00Z');
    assert.equal((await pendingOcrWork(sql)).length,1);
    assert.equal(await recoverReadingUnicode(sql),3);
    const file=await sql.one("SELECT * FROM processing_files WHERE id='f'");
    assert.equal(hash(file.bytes),hash(original));assert.equal(file.bytes_size,original.length);assert.equal(file.ticket_hash,'hash');
    assert.equal(JSON.parse(file.extracted).text,'CONTRATO� DE SERVIÇOS');
    assert.equal((await pendingOcrWork(sql)).length,1,'identificação inicial continua pendente');
    assert.equal((await sql.one('SELECT state FROM reading_jobs')).state,'retry');
    assert.equal((await sql.one('SELECT extraction_hash FROM processing_field_reviews')).extraction_hash,review);
    const result=await sql.one('SELECT * FROM contract_processing');assert.equal(result.revision,5);assert.equal(JSON.parse(result.result).fingerprint,'unicode-recovery:v1');
    const backups=await sql.all('SELECT value FROM settings WHERE key LIKE ?','readingUnicodeRecovery:v1:%');assert.equal(backups.length,3);
    const backup=backups.map(r=>JSON.parse(r.value)).find(r=>r.table==='processing_files');assert.equal(Buffer.from(backup.originalBase64,'base64').toString(),reading);assert.equal(backup.beforeSha256,review);
    assert.equal(await recoverReadingUnicode(sql),0,'recuperação idempotente');assert.equal((await sql.all('SELECT * FROM settings')).length,4);
    await sql.run('UPDATE reading_pages SET reading=?',JSON.stringify({text:'Gravado\0por lote antigo',fields:{}}));
    assert.equal(await recoverReadingUnicode(sql),1,'um lote anterior ao deploy não pode bloquear novamente a fila');
  }finally{db.close();}
});

test('páginas novas são guardadas com Unicode compatível sem perder cobertura',async()=>{
  const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
  db.exec('CREATE TABLE reading_pages(original_hash TEXT,reader_fingerprint TEXT,page INTEGER,reading TEXT,created TEXT,PRIMARY KEY(original_hash,reader_fingerprint,page))');
  try{await saveReadingPage(sql,'original','reader',2,{version:4,text:'Cláusula\0segunda',fields:{},problem:'',completedPages:[2]});
    const saved=JSON.parse((await sql.one('SELECT reading FROM reading_pages')).reading);assert.equal(saved.text,'Cláusula�segunda');assert.deepEqual(saved.completedPages,[2]);
  }finally{db.close();}
});

test('falha de recuperação desfaz a transação e não marca uma recuperação incompleta como concluída',async()=>{
  const db=new DatabaseSync(':memory:'),sql=sqliteSql(db);
  db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE processing_files(id TEXT,demand_id TEXT,extracted TEXT);CREATE TABLE reading_pages(original_hash TEXT,reader_fingerprint TEXT,page INTEGER,reading TEXT);CREATE TABLE contract_processing(demand_id TEXT,result TEXT,revision INTEGER)');
  const before=JSON.stringify({text:'texto\0'});
  try{await sql.run("INSERT INTO processing_files VALUES('f','d',?)",before);await sql.run("INSERT INTO reading_pages VALUES('h','r',1,?)",'{"broken":"\\u0000"');
    await assert.rejects(recoverReadingUnicode(sql));assert.equal((await sql.one('SELECT extracted FROM processing_files')).extracted,before);assert.equal((await sql.all('SELECT * FROM settings')).length,0);
  }finally{db.close();}
});

test('PostgreSQL real recupera 22P05 e permite consultar e continuar a fila', {skip:!process.env.KEDU_PG_URL}, async()=>{
  const url=new URL(process.env.KEDU_PG_URL!);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname),'somente banco local de testes');
  const pg=postgres(url.toString(),{max:1,onnotice:()=>{}}),sql=postgresSql(pg);
  try{
    for(const ddl of [
      'CREATE TEMP TABLE settings(key TEXT PRIMARY KEY,value TEXT)',
      'CREATE TEMP TABLE demands(id TEXT,glpi_id TEXT,stage TEXT)',
      'CREATE TEMP TABLE glpi_tickets(external_id TEXT,hash TEXT,status TEXT,mode TEXT)',
      'CREATE TEMP TABLE processing_files(id TEXT PRIMARY KEY,demand_id TEXT,document_id TEXT,ticket_hash TEXT,name TEXT,extracted TEXT,bytes BYTEA,bytes_size BIGINT,created TEXT,_rowid BIGINT GENERATED BY DEFAULT AS IDENTITY)',
      'CREATE TEMP TABLE reading_pages(original_hash TEXT,reader_fingerprint TEXT,page BIGINT,reading TEXT,created TEXT,PRIMARY KEY(original_hash,reader_fingerprint,page))',
      'CREATE TEMP TABLE contract_processing(demand_id TEXT PRIMARY KEY,ticket_hash TEXT,result TEXT,revision BIGINT)',
      'CREATE TEMP TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT,last_error TEXT,updated BIGINT)',
    ])await pg.unsafe(ddl);
    const damaged=JSON.stringify({text:'CONTRATO\0 DE SERVIÇOS 😀',fields:{},triageOnly:true,pages:3});
    await sql.run("INSERT INTO demands VALUES('d','7','Recebido')");await sql.run("INSERT INTO glpi_tickets VALUES('7','hash','2','real')");
    await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,extracted,bytes,bytes_size,created) VALUES(?,?,?,?,?,?,?,?,?)','f','d','1','hash','Contrato.pdf',damaged,Buffer.from('fixture'),7,'2026-12-14');
    await sql.run("INSERT INTO contract_processing VALUES('d','hash','{}',1)");
    await assert.rejects(pendingOcrWork(sql),(error:any)=>error.code==='22P05');
    assert.equal(await recoverReadingUnicode(sql),1);
    assert.equal((await pendingOcrWork(sql)).length,1);
    assert.equal((await sql.one("SELECT extracted::jsonb->>'text' AS text FROM processing_files")).text,'CONTRATO� DE SERVIÇOS 😀');
    await saveReadingPage(sql,'original','reader',1,{version:4,text:'Página\0 lida',fields:{},problem:''});
    assert.equal((await sql.one("SELECT reading::jsonb->>'text' AS text FROM reading_pages")).text,'Página� lida');
    assert.equal(await recoverReadingUnicode(sql),0);
  }finally{await pg.end({timeout:2});}
});
