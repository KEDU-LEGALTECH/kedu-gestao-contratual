import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {backgroundReadingImage,readingImage,readingPdf,multiframeReadingImage,faintBarcodeReadingImage} from './reading-fixtures.js';
import {backgroundImageReading} from '../server/image-content.js';
import {readProcessingFile} from '../server/file-reading.js';
import {contractReadingScope} from '../server/contract-reading-scope.js';
import {needsReadingRecovery} from '../server/reading-recovery-policy.js';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-background-')),'test.sqlite');
process.env.NODE_ENV='test';process.env.DEMO_SEED='false';process.env.KEDU_ROLE='worker';process.env.KEDU_WORKER_DEFERRED_OCR_ONLY='true';process.env.GLPI_MODE='demo';

test('fundo composto apenas de faixas uniformes registra inspeção e preserva bytes, sem inventar extração',async()=>{
 const bytes=backgroundReadingImage().toBuffer('image/png'),original=Buffer.from(bytes),reading=await backgroundImageReading(bytes);
 assert.ok(reading?.decorative);assert.equal(reading.text,'');assert.deepEqual(reading.fields,{});assert.equal(reading.problem,'');
 assert.equal(reading.contentInspection.originalHash,createHash('sha256').update(bytes).digest('hex'));assert.deepEqual(bytes,original);
 assert.equal(needsReadingRecovery({extracted:JSON.stringify(reading),byteLength:bytes.length}),false);
});
test('letras muito claras, conteúdo legível, barras de alto contraste e imagem inválida continuam para o leitor',async()=>{
 for(const bytes of [backgroundReadingImage(true).toBuffer('image/png'),readingImage().toBuffer('image/png'),backgroundReadingImage(false,true).toBuffer('image/png'),faintBarcodeReadingImage().toBuffer('image/png'),Buffer.from('imagem inválida')])assert.equal(await backgroundImageReading(bytes),null);
});
test('fundo no primeiro quadro não dispensa a leitura dos demais quadros da imagem',async()=>{
 const bytes=await multiframeReadingImage();
 const {default:sharp}=await import('sharp');assert.equal((await sharp(bytes).metadata()).pages,2);
 assert.equal(await backgroundImageReading(bytes),null);
});
test('a identificação do fundo inteiro dispensa OCR, mas uma região vazia não classifica o documento',async()=>{
 const bytes=backgroundReadingImage().toBuffer('image/png');
 const reading=await readProcessingFile(bytes,'anexo.png',{page:1,x:0,y:0,width:1,height:1,rotation:0,identification:true});
 assert.equal((reading as any).decorative,true);assert.equal((reading as any).triageOnly,false);assert.equal(reading.awaitingOcr,false);
 assert.deepEqual(contractReadingScope('anexo.png',{extracted:JSON.stringify(reading),byteLength:bytes.length}),{kind:'support',needsWork:false});
 assert.deepEqual(contractReadingScope('Contrato.png',{extracted:JSON.stringify(reading),byteLength:bytes.length}),{kind:'contract',needsWork:false});
 const previousRole=process.env.KEDU_ROLE,previousEngine=process.env.OCR_ENGINE;process.env.KEDU_ROLE='api';process.env.OCR_ENGINE='legacy';
 try{
  const cropped=await readProcessingFile(bytes,'anexo.png',{page:1,x:0,y:0,width:.5,height:1,rotation:0,identification:true});
  assert.equal(cropped.decorative,undefined);assert.equal(cropped.awaitingOcr,true,'recorte vazio não dispensa a leitura da imagem inteira');
 }finally{process.env.KEDU_ROLE=previousRole;if(previousEngine===undefined)delete process.env.OCR_ENGINE;else process.env.OCR_ENGINE=previousEngine;}
});
test('fluxo oficial mantém fundo como apoio e contrato vazio como pendência, sem alterar originais ou aprovações',async()=>{
 const {sql,now}=await import('../server/db.js');const {processContract}=await import('../server/contract-processing.js');const {saveProcessingFile,fileBytes}=await import('../server/processing-files.js');
 await sql.run("INSERT INTO users VALUES('bg-user','Teste','bg@test.local','Administrador','unused')");
 const bytes=backgroundReadingImage().toBuffer('image/png');
 for(const [did,ticket,name] of [['bg-support','bg-1','anexo.png'],['bg-contract','bg-2','Contrato.png']]){
  await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES(?,?,'A classificar','Recebido','Normal','bg-user','','{}',?)",did,ticket,now());
  const raw={externalId:ticket,title:'Análise contratual',content:'<p>CNPJ: 11.444.777/0001-61</p>',documents:[{id:'1',name}],documentsAvailable:true,followups:[],groups:[],status:'2'};
  await sql.run("INSERT INTO glpi_tickets VALUES(?,'real',?,'2',?,?,'{}','vinculado',?,?,?,NULL)",ticket,raw.title,ticket,JSON.stringify(raw),did,now(),now());
  await saveProcessingFile({id:did+'-f',demand_id:did,document_id:'1',ticket_hash:ticket,name,mime:'image/png',bytes,extracted:JSON.stringify({text:'',fields:{},problem:'Nenhum texto legível',triageOnly:true,awaitingOcr:true,method:'Identificação inicial'}),problem:'Nenhum texto legível',created:now()});
  await processContract(did,null,async()=>{throw Error('Não deveria baixar o original novamente');});
  const file=await sql.one('SELECT * FROM processing_files WHERE id=?',did+'-f'),reading=JSON.parse(file.extracted);
  assert.equal(reading.decorative,true);assert.equal(reading.triageOnly,false);assert.equal(reading.awaitingOcr,false);assert.deepEqual(await fileBytes(file),bytes);
  const result=JSON.parse((await sql.one('SELECT result FROM contract_processing WHERE demand_id=?',did)).result);
  if(did==='bg-contract')assert.ok(result.issues.some((i:any)=>i.label==='Contrato não lido'&&i.missingReason==='empty_source'));
  else assert.equal(result.files.find((f:any)=>f.id===did+'-f').readingScope,'support');
  assert.equal((await sql.one('SELECT count(*) n FROM processing_file_reviews WHERE file_id=?',did+'-f')).n,0);
 }
});
test('PDF genérico parcialmente lido continua a leitura integral em vez de retornar à identificação da capa',async()=>{
 const {sql,now}=await import('../server/db.js');const {processContract}=await import('../server/contract-processing.js');const {saveProcessingFile,fileBytes}=await import('../server/processing-files.js');
 await sql.run("INSERT INTO users VALUES('partial-user','Teste','partial@test.local','Administrador','unused')");
 await sql.run("INSERT INTO demands(id,glpi_id,type,stage,priority,owner,due,data,created) VALUES('partial-generic','partial-ticket','A classificar','Recebido','Normal','partial-user','','{}',?)",now());
 const raw={externalId:'partial-ticket',title:'Análise contratual',content:'<p>CNPJ: 11.444.777/0001-61</p>',documents:[{id:'2',name:'anexo.pdf'}],documentsAvailable:true,followups:[],groups:[],status:'2'};
 await sql.run("INSERT INTO glpi_tickets VALUES('partial-ticket','real',?,'2','partial-hash',?,'{}','vinculado','partial-generic',?,?,NULL)",raw.title,JSON.stringify(raw),now(),now());
 const bytes=readingPdf(false,2,true),previous={version:4,text:'Documento recebido para avaliação interna. A identificação do conteúdo depende das páginas seguintes.',fields:{},method:'PDF com OCR',pages:2,completedPages:[1],pendingPages:[2],incomplete:true,awaitingOcr:true,triageOnly:false};
 await saveProcessingFile({id:'partial-generic-file',demand_id:'partial-generic',document_id:'2',ticket_hash:'partial-hash',name:'anexo.pdf',mime:'application/pdf',bytes,extracted:JSON.stringify(previous),problem:'',created:now()});
 await processContract('partial-generic',null,async()=>{throw Error('Não deveria baixar novamente');});
 const file=await sql.one("SELECT * FROM processing_files WHERE id='partial-generic-file'"),reading=JSON.parse(file.extracted);
 assert.notEqual(reading.triageOnly,true);assert.equal(reading.incomplete,false);assert.equal(reading.pages,2);assert.deepEqual(reading.fields.cnpj,['11.444.777/0001-61']);assert.deepEqual(await fileBytes(file),bytes);
});
