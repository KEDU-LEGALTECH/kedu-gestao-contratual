import {test} from 'node:test';import assert from 'node:assert/strict';
import {continueOcr} from '../scripts/ocr-continue.js';
const at=Date.parse('2026-12-11T15:00:00Z');
const env={GITHUB_REPOSITORY:'KEDU-LEGALTECH/kedu-gestao-contratual',GITHUB_REF:'refs/heads/migracao-supabase',GITHUB_RUN_ID:'10',GH_TOKEN:'synthetic',OCR_BATCHES_LEFT:'3',OCR_PENDING_AFTER:'65',OCR_PROGRESS_BEFORE:'100',OCR_PROGRESS_AFTER:'200',OCR_PAUSED:'false'};
function api(options:{private?:boolean;active?:boolean;status?:number}={}){
 const calls:{url:string;body?:any}[]=[];
 const request=(async(url:any,init:any)=>{calls.push({url:String(url),...(init.body?{body:JSON.parse(init.body)}:{})});if(options.status)return new Response(null,{status:options.status});if(init.method==='POST')return new Response(null,{status:204});return Response.json(String(url).includes('/runs?')?{workflow_runs:[{id:10,status:'in_progress'},...(options.active?[{id:11,status:'queued'}]:[])]}:{private:options.private??false,full_name:env.GITHUB_REPOSITORY});}) as typeof fetch;
 return {calls,request};
}
test('continuação é finita e não duplica o lote atual',async()=>{
 const a=api();let left=3;
 while(left){assert.equal(await continueOcr({...env,OCR_BATCHES_LEFT:String(left)},a.request,at),'continued');const sent=a.calls.at(-1)!.body;assert.equal(sent.ref,'migracao-supabase');assert.equal(sent.inputs.run_worker,true);assert.equal(sent.inputs.remaining_batches,String(--left));}
 const count=a.calls.length;assert.equal(await continueOcr({...env,OCR_BATCHES_LEFT:'0'},a.request,at),'batch_limit');assert.equal(a.calls.length,count);
});
test('sem progresso, fila vazia, pausa, orçamento inválido ou outra branch não consultam GitHub',async()=>{
 const a=api();for(const patch of [{OCR_PROGRESS_AFTER:'100'},{OCR_PROGRESS_AFTER:''},{OCR_PENDING_AFTER:'0'},{OCR_PENDING_AFTER:'x'},{OCR_PAUSED:'true'},{OCR_PAUSED:''},{OCR_BATCHES_LEFT:'4'},{OCR_BATCHES_LEFT:'1.5'},{GITHUB_REF:'refs/heads/another'},{GITHUB_REPOSITORY:'another/repo'}])assert.notEqual(await continueOcr({...env,...patch},a.request,at),'continued');
 assert.equal(a.calls.length,0);
});
test('repositório privado e lote já na fila impedem novo disparo',async()=>{
 const privateRepo=api({private:true});assert.equal(await continueOcr(env,privateRepo.request,at),'not_public');assert.equal(privateRepo.calls.length,1);
 const active=api({active:true});assert.equal(await continueOcr(env,active.request,at),'already_scheduled');assert.equal(active.calls.length,2);
});
test('falha do GitHub não cria laço nem expõe credenciais',async()=>{
 const a=api({status:403});assert.equal(await continueOcr(env,a.request,at),'github_unavailable');assert.equal(a.calls.length,1);
});

test('agendamento atrasado continua fora da janela sem renovar o limite de lotes',async()=>{const a=api();assert.equal(await continueOcr({...env,OCR_BATCHES_LEFT:'1'},a.request,Date.parse('2026-12-12T03:30:00Z')),'continued');assert.equal(a.calls.at(-1)!.body.inputs.remaining_batches,'0');});
