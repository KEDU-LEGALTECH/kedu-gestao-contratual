import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {readingPdf} from './reading-fixtures.js';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-worker-correction-')),'test.sqlite');
process.env.NODE_ENV='test';process.env.DEMO_SEED='false';process.env.KEDU_ROLE='worker';process.env.KEDU_WORKER_DEFERRED_OCR_ONLY='true';process.env.GLPI_MODE='demo';
const {sql,now}=await import('../server/db.js');const {runReadingCycle}=await import('../server/contract-processing.js');
test('worker conclui a cópia corrigida vigente sem reler nem substituir o original',async()=>{
 await sql.run("INSERT INTO users VALUES('u','Teste','u@test.local','Administrador','unused')");
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES('d','42','Contrato de garantia','Recebido','Normal','u','','{}',?)",now());
 const raw={externalId:'42',title:'Análise contratual',content:'<p>CNPJ: 11.444.777/0001-61</p>',documents:[{id:'7',name:'Contrato.pdf'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('42','real',?,'2','hash',?,'{}','vinculado','d',?,?,NULL)",raw.title,JSON.stringify(raw),now(),now());
 const old=JSON.stringify({text:'Original preservado',fields:{},method:'Texto do PDF'}),waiting=JSON.stringify({text:'',fields:{},awaitingOcr:true,problem:'Aguardando leitura com OCR'}),bytes=readingPdf(false);
 for(const [id,hash,extracted] of [['original','hash',old],['corrected','hash:correction:1',waiting]])await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)',id,'d','7',hash,'Contrato.pdf','application/pdf',bytes,extracted,id==='corrected'?'Aguardando leitura com OCR':'',now());
 await runReadingCycle(10000);
 const corrected=await sql.one("SELECT * FROM processing_files WHERE id='corrected'"),read=JSON.parse(corrected.extracted);
 assert.notEqual(read.awaitingOcr,true);assert.deepEqual(read.fields.cnpj,['11.444.777/0001-61']);assert.equal(corrected.problem,'');assert.deepEqual(Buffer.from(corrected.bytes),bytes);
 assert.equal((await sql.one("SELECT extracted FROM processing_files WHERE id='original'")).extracted,old);
 assert.equal((await sql.one("SELECT state FROM reading_jobs WHERE demand_id='d'")).state,'done');
});
