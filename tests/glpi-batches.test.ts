import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RealGlpiSource,glpiConfig,GlpiError,glpiFailure} from '../server/glpi.js';

const config=glpiConfig({GLPI_URL:'https://fake.local/apirest.php',GLPI_GROUP_IDS:'21',GLPI_GROUPS:'',GLPI_APP_TOKEN:'fake-app',GLPI_USER_TOKEN:'fake-user',GLPI_RETRIES:'0'});
function fixture() {
  const calls:string[]=[];
  const fetchMock:typeof fetch=async input=>{
    const path=new URL(String(input)).pathname.split('/apirest.php/')[1];calls.push(path);
    const reply=(body:unknown,status=200)=>Response.json(body,{status});
    if(path==='initSession')return reply({session_token:'fake'});
    if(path==='killSession')return reply(true);
    if(path==='Group/21')return reply({name:'Jurídico'});
    if(path==='Group/21/Group_Ticket')return reply([5,4,3,2,1].map(id=>({tickets_id:id,groups_id:21,type:2})));
    if(/^Ticket\/\d+\/Group_Ticket$/.test(path))return reply([{tickets_id:Number(path.split('/')[1]),groups_id:21,type:2}]);
    if(path==='Ticket/5')return reply(['ERROR','fake-user'],403);
    if(/^Ticket\/\d+$/.test(path))return reply({id:Number(path.split('/')[1]),status:2,global_validation:1});
    if(path==='Ticket/4/Document_Item')return reply(['ERROR_RIGHT_MISSING','fake-user'],403);
    return reply([]);
  };
  return {calls,fetchMock};
}

test('lotes retomam sem redescobrir nem repetir falhas antes dos chamados restantes',async()=>{
  const {calls,fetchMock}=fixture();
  const first=new RealGlpiSource(config,fetchMock,[],new Map(),false,{limit:2});
  assert.deepEqual((await first.read(AbortSignal.timeout(2000))).map(t=>t.externalId),['4']);
  assert.deepEqual(first.failures,['5']);
  assert.deepEqual(first.batch,{remaining:['3','2','1'],total:5,attempted:2});
  assert.ok(first.failureDetails.some(f=>f.path==='Ticket/5'&&f.status===403));
  assert.ok(first.failureDetails.some(f=>f.path==='Ticket/4/Document_Item'&&f.reason==='permissao_negada'));
  assert.doesNotMatch(JSON.stringify(first.failureDetails),/fake-user|fake-app/);
  calls.length=0;
  const second=new RealGlpiSource(config,fetchMock,[],new Map(),false,{limit:2,pending:first.batch!.remaining});
  assert.deepEqual((await second.read(AbortSignal.timeout(2000))).map(t=>t.externalId),['3','2']);
  assert.deepEqual(second.batch!.remaining,['1']);
  assert.ok(!calls.includes('Group/21/Group_Ticket'));
  assert.ok(!calls.includes('Ticket/5'));
  assert.ok(calls.includes('Ticket/3/Group_Ticket'),'a continuação revalida os grupos autorizados');
  const third=new RealGlpiSource(config,fetchMock,[],new Map(),false,{limit:2,pending:second.batch!.remaining});
  assert.deepEqual((await third.read(AbortSignal.timeout(2000))).map(t=>t.externalId),['1']);
  assert.deepEqual(third.batch!.remaining,[]);
});

test('lote sem chamados bem sucedidos mantém continuação e motivo da falha',async()=>{
  const {fetchMock}=fixture();
  const source=new RealGlpiSource(config,fetchMock,[],new Map(),false,{limit:1});
  assert.deepEqual(await source.read(AbortSignal.timeout(2000)),[]);
  assert.deepEqual(source.batch!.remaining,['4','3','2','1']);
  assert.deepEqual(source.failures,['5']);
});

test('limite da execução preserva não iniciados sem registrá-los como falha de acesso',async()=>{
  const {fetchMock}=fixture(),controller=new AbortController();
  const interrupted:typeof fetch=async (input,init)=>{
    if(new URL(String(input)).pathname.endsWith('/Ticket/5')){
      controller.abort();throw new DOMException('Interrompido','AbortError');
    }
    return fetchMock(input,init);
  };
  const source=new RealGlpiSource(config,interrupted,[],new Map(),false,{limit:3});
  assert.deepEqual(await source.read(controller.signal),[]);
  assert.deepEqual(source.batch,{remaining:['4','3','2','1'],total:5,attempted:1});
  assert.deepEqual(source.failures,['5']);
  assert.equal(source.failureDetails[0].reason,'limite_da_execucao');
});

test('diagnóstico distingue HTTP, DNS, conexão e limite sem expor mensagens externas',()=>{
  assert.equal(glpiFailure('1','Ticket/1',new GlpiError('segredo',false,401)).reason,'autenticacao');
  assert.equal(glpiFailure('1','Ticket/1',Error('fetch failed (ENOTFOUND) segredo')).reason,'dns');
  assert.equal(glpiFailure('1','Ticket/1',Error('fetch failed (ENETUNREACH) segredo')).reason,'conexao');
  assert.equal(glpiFailure('1','Ticket/1',Error('Tempo limite de 30s segredo')).reason,'tempo_limite');
  assert.equal(glpiFailure('1','Ticket/1',Error('segredo'),AbortSignal.abort()).reason,'limite_da_execucao');
});
