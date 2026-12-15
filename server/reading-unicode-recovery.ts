import {createHash} from 'node:crypto';
import type {Sql} from './sql.js';
import {compatibleReadingJson,readingJson} from './reading-unicode.js';
const marker = 'readingUnicodeRecovery:v1';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Idempotent, transactional recovery of derived metadata in this database schema.
 * Exact old JSON is archived as base64 before each update. No originals, GLPI
 * records, stages, attempts or approvals are changed. Concurrent starters join
 * the same PostgreSQL advisory lock. Invalid JSON is not silently discarded. */
export async function recoverReadingUnicode(sql: Sql) {
  return sql.transaction(async () => {
    if (sql.dialect === 'postgres') await sql.one("SELECT pg_advisory_xact_lock(hashtext(current_schema() || '.kedu_reading_unicode_v1')::bigint)");
    let recovered = 0;
    const affected = new Set<string>();
    const sources = [
      {table:'processing_files',column:'extracted',keys:['id']},
      {table:'reading_pages',column:'reading',keys:['original_hash','reader_fingerprint','page']},
      {table:'contract_processing',column:'result',keys:['demand_id']},
    ];
    for (const {table,column,keys} of sources) {
      // Plain text selection: casting the damaged value to jsonb causes 22P05.
      const rows = await sql.all(`SELECT ${keys.join(',')},${column}${table==='processing_files'?',demand_id':''} FROM ${table} WHERE ${column} LIKE ?`, sql.dialect==='postgres'?'%\\\\u%':'%\\u%');
      for (const row of rows) {
        const before = row[column], after = compatibleReadingJson(before);
        if (before === after) continue;
        const identity = keys.map(key => row[key]);
        const key = marker + ':' + hash(JSON.stringify([table,column,identity,hash(before)]));
        await sql.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING', key,
          readingJson({table,column,identity,beforeSha256:hash(before),afterSha256:hash(after),originalBase64:Buffer.from(before).toString('base64'),at:new Date().toISOString()}));
        const result = await sql.run(`UPDATE ${table} SET ${column}=? WHERE ${keys.map(key=>key+'=?').join(' AND ')} AND ${column}=?`, after,...identity,before);
        recovered += result.changes;
        if (result.changes && table==='processing_files') affected.add(row.demand_id);
      }
    }
    // Recompute derived comparisons; do not carry human confirmation hashes to
    // a changed extraction or manufacture a new approval.
    for (const did of affected) {
      const row = await sql.one('SELECT result FROM contract_processing WHERE demand_id=?', did);
      if (row) await sql.run('UPDATE contract_processing SET result=?,revision=revision+1 WHERE demand_id=?',
        readingJson({...JSON.parse(row.result),fingerprint:'unicode-recovery:v1'}),did);
    }
    if (recovered)
      await sql.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',marker,readingJson({recovered,at:new Date().toISOString()}));
    return recovered;
  });
}
