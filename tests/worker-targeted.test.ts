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


test('worker reconcilia falha esgotada já recuperada sem reler nem alterar a conferência',async()=>{
 const did='legacy-settled',hash='legacy-hash';
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES(?,'44','Contrato de garantia','Recebido','Normal','u','','{}',?)",did,now());
 const raw={externalId:'44',title:'Análise contratual',documents:[{id:'9',name:'Contrato.txt.pdf'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('44','real',?,'2',?,?,'{}','vinculado',?,?,?,NULL)",raw.title,hash,JSON.stringify(raw),did,now(),now());
 const reading={version:4,text:'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\nCONTRATANTE: ESCOLA EXEMPLO LTDA\nCláusula 1: serviços de gestão.',fields:{razaoSocial:['ESCOLA EXEMPLO LTDA']},pages:1,method:'Texto do PDF',needsReview:false};
 const extracted=JSON.stringify(reading),bytes=Buffer.from('original preservado');
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','legacy-file',did,'9',hash,'Contrato.txt.pdf','application/pdf',bytes,extracted,'',now());
 const {ensureProcessing,saveProcessingResult}=await import('../server/contract-processing.js');await ensureProcessing(did);const before=await saveProcessingResult(did);
 await sql.run("INSERT INTO reading_jobs(demand_id,ticket_hash,state,attempts,available_at,updated,last_error) VALUES(?,?,'exhausted',3,0,0,'antiga leitura sem texto')",did,hash);
 const failure={ticketHash:hash,at:now(),reason:'antiga leitura sem texto'};await sql.run('INSERT INTO settings VALUES(?,?)','readingFailure:'+did,JSON.stringify(failure));
 await runReadingCycle(10000);
 assert.equal((await sql.one('SELECT state FROM reading_jobs WHERE demand_id=?',did)).state,'done');
 const archived=JSON.parse((await sql.one('SELECT value FROM settings WHERE key=?','readingSettlement:'+did+':'+hash+':0')).value);assert.equal(archived.previous.last_error,failure.reason);assert.equal(archived.previous.attempts,3);
 const diagnostic=JSON.parse((await sql.one('SELECT value FROM settings WHERE key=?','readingFailure:'+did)).value);assert.equal(diagnostic.reason,failure.reason);assert.ok(diagnostic.resolvedAt);
 const after=JSON.parse((await sql.one('SELECT result FROM contract_processing WHERE demand_id=?',did)).result);assert.equal(after.automaticReadingFailure,null);assert.deepEqual(after.comparisons,before!.comparisons);assert.deepEqual(after.issues,JSON.parse(JSON.stringify(before!.issues)));
 const original=await sql.one("SELECT bytes,extracted FROM processing_files WHERE id='legacy-file'");assert.deepEqual(Buffer.from(original.bytes),bytes);assert.equal(original.extracted,extracted);
});

test('worker exclusivo de OCR preserva falha de download ainda não recuperada pela API',async()=>{
 const did='digital-unresolved',hash='digital-hash';await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES(?,'45','Contrato de garantia','Recebido','Normal','u','','{}',?)",did,now());
 const raw={externalId:'45',title:'Análise contratual',documents:[{id:'10',name:'Contrato.docx'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('45','real',?,'2',?,?,'{}','vinculado',?,?,?,NULL)",raw.title,hash,JSON.stringify(raw),did,now(),now());
 const {ensureProcessing}=await import('../server/contract-processing.js');await ensureProcessing(did);
 await sql.run("INSERT INTO reading_jobs(demand_id,ticket_hash,state,attempts,available_at,updated,last_error) VALUES(?,?,'exhausted',3,0,0,'download indisponível')",did,hash);
 await sql.run('INSERT INTO settings VALUES(?,?)','readingFailure:'+did,JSON.stringify({ticketHash:hash,at:now(),reason:'download indisponível'}));
 await runReadingCycle(10000);assert.equal((await sql.one('SELECT state FROM reading_jobs WHERE demand_id=?',did)).state,'exhausted');assert.equal(JSON.parse((await sql.one('SELECT value FROM settings WHERE key=?','readingFailure:'+did)).value).resolvedAt,undefined);
});


test('worker conclui leitura integral após identificação inicial esgotada sem alterar o original',async()=>{
 const did='initial-full',hash='initial-hash';await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES(?,'46','Contrato de garantia','Recebido','Normal','u','','{}',?)",did,now());
 const raw={externalId:'46',title:'Análise contratual',documents:[{id:'11',name:'anexo.pdf'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('46','real',?,'2',?,?,'{}','vinculado',?,?,?,NULL)",raw.title,hash,JSON.stringify(raw),did,now(),now());
 const {readingPdf}=await import('./reading-fixtures.js');const bytes=readingPdf(false,2,true),extracted=JSON.stringify({version:4,text:'Identificação inicial inconclusiva',fields:{},pages:2,triageOnly:true,method:'Identificação inicial',needsReview:false});
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','initial-full-file',did,'11',hash,'anexo.pdf','application/pdf',bytes,extracted,'',now());
 const {ensureProcessing}=await import('../server/contract-processing.js');await ensureProcessing(did);
 await sql.run("INSERT INTO reading_jobs(demand_id,ticket_hash,state,attempts,available_at,updated,last_error) VALUES(?,?,'exhausted',3,0,0,'identificação sem campos')",did,hash);
 await runReadingCycle(20000);const file=await sql.one("SELECT * FROM processing_files WHERE id='initial-full-file'");const reading=JSON.parse(file.extracted);
 assert.notEqual(reading.triageOnly,true);assert.notEqual(reading.incomplete,true);assert.equal(reading.pages,2);assert.ok(reading.fields.cnpj?.length);assert.deepEqual(Buffer.from(file.bytes),bytes);assert.equal((await sql.one('SELECT state FROM reading_jobs WHERE demand_id=?',did)).state,'done');
 const history=await sql.all("SELECT value FROM settings WHERE key LIKE ?",'readingHandoff:'+did+':%');assert.equal(history.length,1);assert.equal(JSON.parse(history[0].value).previous.last_error,'identificação sem campos');
});
