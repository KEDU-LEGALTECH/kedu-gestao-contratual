import {test,after} from 'node:test';import assert from 'node:assert/strict';import{mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-model-preview-')),'test.sqlite');process.env.NODE_ENV='test';process.env.DEMO_SEED='true';
const {default:app}=await import('../server/index.js');const{sql}=await import('../server/db.js');const{paragraphs}=await import('../server/documents.js');
const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.on('listening',resolve));after(()=>server.close());
const base='http://127.0.0.1:'+(server.address() as any).port+'/api';
async function request(path:string,body?:any,cookie=''){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',cookie},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]||''};}
const legal=(await request('/login',{email:'juridico@demo.kedu.local',password:'Kedu-demo-2026!'})).cookie;
const risk=(await request('/login',{email:'risco@demo.kedu.local',password:'Kedu-demo-2026!'})).cookie;
test('prévia por versão não cria demanda nem aprovação e permite registrar referência para os bytes exatos',async()=>{
 const catalog=await request('/templates/official',undefined,legal);const model=catalog.data.find((m:any)=>m.document_type==='Aditivo'&&m.subtype==='Cashback');assert.ok(model);
 const before=(await sql.one('SELECT count(*) AS n FROM demands')).n;
 const input={reference:'Parecer fictício da revisão da versão 1',attested:true,expected_hash:model.template_hash};
 assert.equal((await request('/templates/'+model.version_id+'/homologate',input,legal)).status,400,'prévia continua obrigatória');
 assert.equal((await request('/templates/'+model.version_id+'/review-preview',{},risk)).status,403);
 const prepared=await request('/templates/'+model.version_id+'/review-preview',{},legal);assert.equal(prepared.status,200);assert.equal(prepared.data.template_hash,model.template_hash);
 assert.equal((await sql.one('SELECT count(*) AS n FROM demands')).n,before);assert.equal((await sql.one('SELECT count(*) AS n FROM template_homologations')).n,0);
 const stored=await sql.one('SELECT * FROM template_review_previews WHERE version_id=?',model.version_id);const text=paragraphs(Buffer.from(stored.bytes)).join('\n');assert.match(text,/NÃO UTILIZAR PARA ASSINATURA/);assert.match(text,/PENDENTE:/);
 const download=await fetch(base.replace(/\/api$/,'')+prepared.data.download,{headers:{cookie:legal}});assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),Buffer.from(stored.bytes));
 await request('/templates/'+model.version_id+'/review-preview',{},legal);assert.equal((await sql.one('SELECT count(*) AS n FROM template_review_previews')).n,1,'não acumula uma prévia a cada clique');
 assert.equal((await request('/templates/'+model.version_id+'/homologate',{...input,expected_hash:'0'.repeat(64)},legal)).status,409);
 assert.equal((await request('/templates/'+model.version_id+'/homologate',{...input,attested:false},legal)).status,400);
 assert.equal((await request('/templates/'+model.version_id+'/homologate',input,risk)).status,403);
 const result=await request('/templates/'+model.version_id+'/homologate',input,legal);assert.equal(result.status,200,JSON.stringify(result.data));
 const approved=await sql.one('SELECT * FROM template_homologations WHERE version_id=?',model.version_id);assert.equal(approved.template_hash,model.template_hash);assert.equal(approved.reference,input.reference);
 assert.equal((await request('/templates/'+model.version_id+'/homologate',input,legal)).status,400,'homologação permanece imutável');
});
