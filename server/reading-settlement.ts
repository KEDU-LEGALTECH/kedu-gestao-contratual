import type {Sql} from './sql.js';

/** A resolved diagnostic remains in settings as history; it is never a human approval. */
export function activeReadingFailure(failure:any,hash:string):string|null {
 return failure?.ticketHash===hash&&!failure.resolvedAt?failure.reason||null:null;
}
/** Called only after the scanner verified no file recovery or targeted work remains. */
export async function resolveReadingFailure(sql:Sql,demand:string,hash:string){
 return sql.transaction(async()=>{
  const job=await sql.one('SELECT state FROM reading_jobs WHERE demand_id=? AND ticket_hash=?',demand,hash);
  if(job?.state!=='done')return false;
  const row=await sql.one('SELECT value FROM settings WHERE key=?','readingFailure:'+demand);
  if(!row)return false;
  const saved=JSON.parse(row.value);
  if(saved.ticketHash!==hash||saved.resolvedAt)return false;
  // The version/value predicate avoids overwriting a diagnostic replaced by another process.
  const result=await sql.run('UPDATE settings SET value=? WHERE key=? AND value=?',JSON.stringify({...saved,resolvedAt:new Date().toISOString(),resolution:'no_remaining_recovery'}),'readingFailure:'+demand,row.value);
  return result.changes>0;
 });
}
