import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {sqliteSql} from '../server/sql.js';import {activeReadingFailure,resolveReadingFailure} from '../server/reading-settlement.js';
test('diagnóstico resolvido preserva motivo original e não reaparece como falha ativa',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE reading_jobs(demand_id TEXT,ticket_hash TEXT,state TEXT);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');const sql=sqliteSql(db);
 const saved={ticketHash:'hash',at:'2026-12-01T12:00:00Z',reason:'Leitura antiga sem texto'};
 db.prepare('INSERT INTO settings VALUES(?,?)').run('readingFailure:d',JSON.stringify(saved));db.prepare('INSERT INTO reading_jobs VALUES(?,?,?)').run('d','hash','exhausted');
 try{assert.equal(await resolveReadingFailure(sql,'d','hash'),false);assert.equal(await resolveReadingFailure(sql,'d','other-hash'),false);
  db.exec("UPDATE reading_jobs SET state='done'");assert.equal(await resolveReadingFailure(sql,'d','hash'),true);
  const history=JSON.parse((db.prepare('SELECT value FROM settings').get() as any).value);assert.equal(history.reason,saved.reason);assert.equal(history.at,saved.at);assert.ok(history.resolvedAt);assert.equal(activeReadingFailure(history,'hash'),null);assert.equal(activeReadingFailure(saved,'hash'),saved.reason);assert.equal(activeReadingFailure(saved,'other-hash'),null);assert.equal(await resolveReadingFailure(sql,'d','hash'),false);
 }finally{db.close();}
});
