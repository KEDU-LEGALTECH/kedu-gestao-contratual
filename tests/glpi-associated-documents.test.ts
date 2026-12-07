import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GlpiClient,glpiConfig,readTicketTimeline,RealGlpiSource,associatedTicketDocuments} from '../server/glpi.js';

const metadata={id:51,filename:'Contrato de teste.pdf',mime:'application/pdf',sha1sum:'hash-de-teste'};
function fixture(options:{privateEntry?:boolean;missingEntries?:boolean;malformedEntry?:boolean;inventory?:unknown;foreign?:boolean;metadataDenied?:boolean;rootAllowed?:boolean}={}) {
 const paths:string[]=[];
 const fake:typeof fetch=async input=>{
  const u=new URL(String(input)),p=u.pathname.replace('/apirest.php/','');paths.push(p);
  const deny=()=>Response.json(['ERROR_RIGHT_MISSING'],{status:403});
  if(p==='initSession')return Response.json({session_token:'test-session'});
  if(p==='killSession')return Response.json(true);
  if(p==='Ticket/42/Group_Ticket')return Response.json([{groups_id:7,type:2}]);
  if(p==='Group/7')return Response.json({id:7,name:'JURIDICO'});
  if(p==='Ticket/42')return Response.json({id:options.foreign?43:42,name:'Contrato',status:2,global_validation:2,
   _documents:options.inventory===undefined?[metadata]:options.inventory});
  if(p==='Ticket/42/Document_Item'&&options.rootAllowed)return Response.json([{documents_id:51}]);
  if(p.endsWith('/Document_Item'))return deny();
  if(p==='Ticket/42/ITILFollowup') {
   if(options.missingEntries)return Response.json(['ERROR_UNAVAILABLE'],{status:503});
   if(options.malformedEntry)return Response.json([null,{id:9,is_private:'inválido'}]);
   return Response.json([{id:9,content:'Mensagem de teste',is_private:options.privateEntry?1:0}]);
  }
  if(/^Ticket\/42\/(TicketTask|TicketValidation|ITILSolution|Log)$/.test(p))return Response.json([]);
  if(p==='Document/51')return options.metadataDenied?deny():Response.json(metadata);
  return Response.json([],{status:404});
 };
 const config=glpiConfig({GLPI_URL:'http://127.0.0.1/apirest.php',GLPI_APP_TOKEN:'app',GLPI_USER_TOKEN:'user',GLPI_GROUPS:'',GLPI_GROUP_IDS:'7',GLPI_RETRIES:'0'});
 return {client:new GlpiClient(config,fake),source:new RealGlpiSource(config,fake),paths};
}

test('inventário autorizado recupera anexos e metadados sem inventar a mensagem de origem',async()=>{
 const f=fixture(),failures:unknown[]=[];
 const r=await readTicketTimeline(f.client,'42',AbortSignal.timeout(3000),2,x=>failures.push(x));
 assert.equal(r.complete,true);assert.equal(r.approvalCoverage,'complete');
 assert.deepEqual([...r.documentIds],['51']);assert.deepEqual(r.documentLinks,{});
 assert.equal(r.documentMetadata.get('51').filename,metadata.filename);
 assert.deepEqual(failures,[],'403 recuperado não é uma falha de cobertura');
 const t=await f.source.readOne('42',AbortSignal.timeout(3000));
 assert.equal(t.documentsAvailable,true);assert.equal(t.timelineCoverage,'complete');
 assert.deepEqual(t.documents,[{id:'51',name:metadata.filename,mime:metadata.mime,sha1:metadata.sha1sum}]);
 assert.ok(!f.paths.includes('Document/51'),'usa metadados do chamado em vez da rota bloqueada');
});

test('registro privado ou enumeração incompleta impede incorporar anexos sem origem comprovada',async()=>{
 for(const options of [{privateEntry:true},{missingEntries:true},{malformedEntry:true}]){
  const f=fixture(options),r=await readTicketTimeline(f.client,'42',AbortSignal.timeout(3000),2);
  assert.equal(r.complete,false);assert.deepEqual([...r.documentIds],[]);assert.equal(r.documentMetadata.size,0);
 }
});

test('vínculo público comprovado permanece utilizável mesmo com registros privados',async()=>{
 const f=fixture({privateEntry:true,rootAllowed:true,metadataDenied:true});
 const t=await f.source.readOne('42',AbortSignal.timeout(3000));
 assert.deepEqual(t.documentLinks?.initial,['51']);assert.equal(t.documents[0].name,metadata.filename);
});

test('inventários ausentes, de outro chamado ou malformados não viram cobertura completa',async()=>{
 for(const options of [{foreign:true},{inventory:null},{inventory:['ERROR_RIGHT_MISSING']},{inventory:[{id:51}]}]){
  const f=fixture(options);
  await assert.rejects(associatedTicketDocuments(f.client,'42',AbortSignal.timeout(3000)),/Inventário/);
  const r=await readTicketTimeline(f.client,'42',AbortSignal.timeout(3000),2);
  assert.equal(r.complete,false);assert.equal(r.documentIds.size,0);
 }
 const f=fixture({inventory:[]});
 const r=await readTicketTimeline(f.client,'42',AbortSignal.timeout(3000),2);
 assert.equal(r.complete,true);assert.equal(r.documentIds.size,0,'inventário vazio explícito é válido');
});
