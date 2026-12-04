import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.NODE_ENV='test';
process.env.KEDU_DATABASE='sqlite';
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'kedu-sync-cycle-')),'test.sqlite');
process.env.GLPI_MODE='real';
process.env.GLPI_URL='https://fake.local/apirest.php';
process.env.GLPI_GROUP_IDS='21';process.env.GLPI_GROUPS='';
process.env.GLPI_APP_TOKEN='fake-app';process.env.GLPI_USER_TOKEN='fake-user';
process.env.GLPI_INCLUDE_OPEN='false';process.env.GLPI_INCLUDE_PENDING='false';
process.env.GLPI_MAX_TICKETS='200';process.env.GLPI_RETRIES='0';
const {sql}=await import('../server/db.js');
const {syncGlpi,glpiStatus,runDueSync}=await import('../server/glpi-sync.js');
const {readSyncCycle,claimSyncLease,releaseSyncLease}=await import('../server/glpi-sync-state.js');

test('ciclo persistente importa o lote restante após reinício e não conclui com falhas',async()=>{
  const original=globalThis.fetch,calls:string[]=[];
  let granted=false;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));assert.equal(url.hostname,'fake.local');
    const path=url.pathname.split('/apirest.php/')[1];calls.push(path);
    const reply=(body:unknown,status=200)=>Response.json(body,{status});
    if(path==='initSession')return reply({session_token:'fake'});
    if(path==='killSession')return reply(true);
    if(path==='Group/21')return reply({name:'Jurídico'});
    if(path==='Group/21/Group_Ticket'){
      const [start,end]=(url.searchParams.get('range')||'0-49').split('-').map(Number);
      const all=(granted?[1]:Array.from({length:101},(_,i)=>101-i)).map(id=>({tickets_id:id,groups_id:21,type:2}));
      const items=all.slice(start,end+1);
      return Response.json(items,{headers:{'Content-Range':`${start}-${Math.min(end,all.length-1)}/${all.length}`}});
    }
    if(/^Ticket\/\d+\/Group_Ticket$/.test(path))return reply([{tickets_id:Number(path.split('/')[1]),groups_id:21,type:2}]);
    if(path==='Ticket/101'&&!granted)return reply(['ERROR_RIGHT_MISSING'],403);
    if(/^Ticket\/\d+$/.test(path))return reply({id:Number(path.split('/')[1]),name:'Solicitação fictícia',status:2,global_validation:1});
    return reply([]);
  };
  try {
    process.env.GLPI_SYNC_TIMES='00:00';
    await sql.run("INSERT INTO sync_logs VALUES('completed-slot','Concluído',0,'Ciclo anterior fictício',?)",new Date().toISOString());
    const first=await syncGlpi(null);
    assert.equal(first.read,99);assert.equal(first.pendingTickets,1);
    const saved=await readSyncCycle(sql);
    assert.deepEqual(saved?.pending,['1']);assert.deepEqual(saved?.failures,['101']);
    assert.deepEqual((await glpiStatus()).progress,{processed:100,total:101,pending:1});
    assert.equal((await glpiStatus()).running,false);
    calls.length=0;
    // Reload the module to simulate a new server instance; only the DB carries the cursor.
    const fresh=await import(new URL('../server/glpi-sync.ts?instance=continuation',import.meta.url).href);
    await sql.run("CREATE TRIGGER fail_batch BEFORE INSERT ON glpi_tickets WHEN NEW.external_id='1' BEGIN SELECT RAISE(ABORT,'falha simulada ao salvar'); END");
    await assert.rejects(fresh.syncGlpi(null),/falha simulada ao salvar/);
    assert.deepEqual(await readSyncCycle(sql),saved,'gravação que falhou não avança a continuação');
    assert.equal(await sql.one("SELECT external_id FROM glpi_tickets WHERE external_id='1'"),undefined);
    assert.equal((await glpiStatus()).running,false,'falha de gravação também libera a reserva');
    await sql.run('DROP TRIGGER fail_batch');
    const scheduled=await fresh.runDueSync();
    assert.equal(scheduled.synced,true,'continua mesmo que o horário diário já tivesse sido concluído antes do ciclo manual');
    const second=scheduled.summary;
    assert.equal(second.read,1);assert.equal(second.pendingTickets,0);assert.equal(second.cycleComplete,false);
    assert.equal((await sql.one('SELECT count(*) AS n FROM glpi_tickets')).n,100);
    assert.deepEqual((await readSyncCycle(sql))?.failures,['101'],'preserva falha ainda não importada para o próximo ciclo');
    assert.ok(!calls.includes('Ticket/101'));assert.ok(!calls.includes('Group/21/Group_Ticket'));
    const log=await sql.one('SELECT * FROM sync_logs ORDER BY rowid DESC LIMIT 1');
    assert.equal(log.status,'Parcial');assert.match(log.message,/101\/101/);assert.match(log.message,/101\)/);
    granted=true;calls.length=0;
    await fresh.syncGlpi(null);
    assert.ok(calls.includes('Ticket/101'),'falha fora da lista recente continua sendo tentada');
    assert.ok(await sql.one("SELECT external_id FROM glpi_tickets WHERE external_id='101'"));
    await fresh.syncGlpi(null);
    assert.equal(await readSyncCycle(sql),null,'ciclo completo sem falhas libera a continuação');
  } finally {globalThis.fetch=original;}
});

test('agendador vê reserva de outra instância e sincronização manual responde conflito',async()=>{
  const lease=await claimSyncLease(sql,'outro-servidor',230000);assert.ok(lease);
  try {
    assert.deepEqual(await runDueSync(),{synced:false,reason:'running'});
    await assert.rejects(syncGlpi(null),(error:any)=>error.status===409);
    assert.equal((await glpiStatus()).running,true,'tentativa recusada preserva a reserva da outra instância');
  } finally {await releaseSyncLease(sql,lease);}
});
