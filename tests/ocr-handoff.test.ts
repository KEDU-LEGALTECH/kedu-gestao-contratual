import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-ocr-handoff-')),'test.sqlite');
process.env.NODE_ENV='test';process.env.DEMO_SEED='false';process.env.KEDU_ROLE='api';process.env.GLPI_MODE='demo';
const {sql,now}=await import('../server/db.js');
const {runReadingCycle}=await import('../server/contract-processing.js');
test('ciclos da API mantêm imagem aguardando OCR na fila sem consumir tentativas ou alterar a extração',async()=>{
 const raw={externalId:'42',title:'JURIDICO : SOLICITAÇÃO DE CONTRATO PARA ESCOLAS',status:'2',content:'<p>CNPJ: 11.444.777/0001-61</p>',created:'',updated:'',groups:[],followups:[],documentsAvailable:true,documents:[{id:'7',name:'Contrato.pdf'},{id:'8',name:'Aditivo.pdf'}]};
 await sql.run("INSERT INTO users VALUES('u','Teste','u@test.local','Administrador','unused')");
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES('ocr','42','Contrato de garantia','Recebido','Normal','u','','{}',?)",now());
 await sql.run("INSERT INTO glpi_tickets VALUES('42','real',?,'2','hash',?,'{}','vinculado','ocr',?,?,NULL)",raw.title,JSON.stringify(raw),now(),now());
 const extracted=JSON.stringify({text:'',fields:{},awaitingOcr:true,problem:'Aguardando leitura com OCR',method:'inconclusiva'});
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','f','ocr','7','hash','Contrato.pdf','application/pdf',Buffer.from('original-ficticio'),extracted,'Aguardando leitura com OCR',now());
 const partial=JSON.stringify({text:'CONTRATO DE PRESTAÇÃO DE SERVIÇOS',fields:{},pages:2,incomplete:true,completedPages:[1],pendingPages:[2],method:'PDF com OCR'});
 await sql.run('INSERT INTO processing_files(id,demand_id,document_id,ticket_hash,name,mime,bytes,extracted,problem,created) VALUES(?,?,?,?,?,?,?,?,?,?)','p','ocr','8','hash','Aditivo.pdf','application/pdf',Buffer.from('original-parcial-ficticio'),partial,'',now());
 for(let i=0;i<2;i++){
  await runReadingCycle(10000);
  const j=await sql.one("SELECT state,attempts,last_error FROM reading_jobs WHERE demand_id='ocr'");
  assert.equal(j.state,'queued');assert.equal(j.attempts,0);assert.match(j.last_error,/^ocr-worker:/);
  assert.equal((await sql.one("SELECT extracted FROM processing_files WHERE id='f'")).extracted,extracted);
  assert.equal((await sql.one("SELECT extracted FROM processing_files WHERE id='p'")).extracted,partial,'API não tenta OCR direcionado de arquivo parcial reservado ao worker');
 }
});
