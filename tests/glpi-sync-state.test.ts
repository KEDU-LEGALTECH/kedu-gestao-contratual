import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sqliteSql} from '../server/sql.js';
import {claimSyncLease,releaseSyncLease,sharedSyncStatus,saveSyncCycle,readSyncCycle} from '../server/glpi-sync-state.js';

test('duas instâncias disputam a mesma reserva, com expiração e liberação pelo proprietário',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'kedu-sync-lease-'));
  const first=new DatabaseSync(join(folder,'test.sqlite'));
  first.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const second=new DatabaseSync(join(folder,'test.sqlite'));
  const a=sqliteSql(first),b=sqliteSql(second),stamp=Date.now();
  try {
    const lease=await claimSyncLease(a,'primeira',230000,stamp);
    assert.ok(lease);
    assert.equal(await claimSyncLease(b,'segunda',230000,stamp),null);
    assert.deepEqual(await sharedSyncStatus(b,stamp),{running:true,startedAt:new Date(stamp).toISOString()});
    assert.equal((await sharedSyncStatus(b,stamp+900001)).running,false);
    const successor=await claimSyncLease(b,'segunda',230000,stamp+900001);
    assert.ok(successor);
    await releaseSyncLease(a,lease);
    assert.equal((await sharedSyncStatus(a,stamp+900001)).running,true,'uma execução antiga não libera sua sucessora');
    await releaseSyncLease(b,successor);
    assert.equal((await sharedSyncStatus(a,stamp+900001)).running,false);
  } finally {first.close();second.close();rmSync(folder,{recursive:true,force:true});}
});

test('continuação reverte junto com a transação que falha',async()=>{
  const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const sql=sqliteSql(db);
  const cycle={scope:'configuracao',pending:['3','2','1'],failures:['4'],processed:1,total:4,startedAt:'2026-12-04T12:00:00Z'};
  try {
    await saveSyncCycle(sql,cycle);
    await assert.rejects(sql.transaction(async()=>{
      await saveSyncCycle(sql,{...cycle,pending:['1'],processed:3});
      throw Error('falha ao importar');
    }),/falha ao importar/);
    assert.deepEqual(await readSyncCycle(sql),cycle);
    await saveSyncCycle(sql,null);assert.equal(await readSyncCycle(sql),null);
  } finally {db.close();}
});
