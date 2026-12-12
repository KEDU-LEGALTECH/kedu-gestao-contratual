import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {readingImage} from './reading-fixtures.js';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-worker-targeted-')),'test.sqlite');
process.env.NODE_ENV='test';process.env.DEMO_SEED='false';process.env.KEDU_ROLE='worker';process.env.KEDU_WORKER_DEFERRED_OCR_ONLY='true';process.env.GLPI_MODE='demo';
const {sql,now}=await import('../server/db.js');const {runReadingCycle}=await import('../server/contract-processing.js');
test('worker relê alvo de contrato completo sem flags de página pendente e preserva original e campos confirmados',async()=>{
 await sql.run("INSERT INTO users VALUES('u','Teste','u@test.local','Administrador','unused')");
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES('d','42','Contrato de garantia','Recebido','Normal','u','','{}',?)",now());
 const raw={externalId:'42',title:'Análise contratual',content:'<p>CNPJ: 11.444.777/0001-61</p>',documents:[{id:'7',name:'Contrato.png'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('42','real',?,'2','hash',?,'{}','vinculado','d',?,?,NULL)",raw.title,JSON.stringify(raw),now(),now());
 const previous={text:'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\nCONTRATANTE: ESCOLA EXEMPLO LTDA, CNPJ: ilegível\nCláusula 1: serviços de gestão.',fields:{razaoSocial:['ESCOLA EXEMPLO LTDA']},pages:1,method:'OCR de imagem',needsReview:true,confidence:60};
 const bytes=readingImage().toBuffer('image/png'),extracted=JSON.stringify(previous);
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','f','d','7','hash','Contrato.png','image/png',bytes,extracted,'',now());
 await sql.run("INSERT INTO contract_processing(demand_id,ticket_hash,status,revision,result,updated) VALUES('d','hash','Conferência parcial',1,?,?)",JSON.stringify({comparisons:[{field:'cnpj',status:'missing',source:'Contrato.png'}]}),now());
 const {sha256}=await import('../server/official-templates.js');
 await sql.run("INSERT INTO processing_field_reviews VALUES('f','razaoSocial',?,'ESCOLA EXEMPLO LTDA','u',?)",sha256(Buffer.from(extracted)),now());
 await runReadingCycle(20000);
 const file=await sql.one("SELECT * FROM processing_files WHERE id='f'"),read=JSON.parse(file.extracted);
 assert.ok(read.targetedAttempts?.length,'o worker deve executar a releitura, em vez de ignorar o alvo');
 assert.deepEqual(read.fields.cnpj,['11.444.777/0001-61']);assert.deepEqual(read.fields.razaoSocial,previous.fields.razaoSocial);assert.equal(read.text,previous.text);assert.deepEqual(Buffer.from(file.bytes),bytes);
 const confirmed=await sql.one("SELECT * FROM processing_field_reviews WHERE file_id='f'");assert.equal(confirmed.value,'ESCOLA EXEMPLO LTDA');assert.equal(confirmed.extraction_hash,sha256(Buffer.from(file.extracted)));
});

test('worker encerra reserva de OCR sem alvo elegível e mantém a dúvida de referência',async()=>{
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES('reference-only','43','Contrato de garantia','Recebido','Normal','u','','{}',?)",now());
 const raw={externalId:'43',title:'Análise contratual',documents:[{id:'8',name:'Contrato.png'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('43','real',?,'2','reference-hash',?,'{}','vinculado','reference-only',?,?,NULL)",raw.title,JSON.stringify(raw),now(),now());
 const reading={version:4,text:'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\nCONTRATANTE: ESCOLA EXEMPLO LTDA\nCláusula 1: serviços de gestão.',fields:{razaoSocial:['ESCOLA EXEMPLO LTDA']},pages:1,completedPages:[1],pendingPages:[],method:'OCR de imagem',needsReview:true,confidence:90};const extracted=JSON.stringify(reading),bytes=readingImage().toBuffer('image/png');
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','reference-file','reference-only','8','reference-hash','Contrato.png','image/png',bytes,extracted,'',now());
 const result=JSON.stringify({comparisons:[{field:'razaoSocial',status:'review',source:'Contrato.png',reviewReason:{code:'reference_trade_name'}}]});
 await sql.run("INSERT INTO contract_processing(demand_id,ticket_hash,status,revision,result,updated) VALUES('reference-only','reference-hash','Conferência parcial',1,?,?)",result,now());
 await sql.run("INSERT INTO reading_jobs(demand_id,ticket_hash,state,attempts,available_at,updated,last_error) VALUES('reference-only','reference-hash','retry',0,?,?,'ocr-worker:targeted-fields')",Date.now()+3600000,Date.now());
 await runReadingCycle(10000);
 assert.equal((await sql.one("SELECT state FROM reading_jobs WHERE demand_id='reference-only'")).state,'done');
 assert.equal((await sql.one("SELECT result FROM contract_processing WHERE demand_id='reference-only'")).result,result);
 const file=await sql.one("SELECT extracted,bytes FROM processing_files WHERE id='reference-file'");assert.equal(file.extracted,extracted);assert.deepEqual(Buffer.from(file.bytes),bytes);
});
