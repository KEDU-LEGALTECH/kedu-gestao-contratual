import type {Sql} from './sql.js';
import {reusableReading} from './pdf-page-recovery.js';
/** Progress, never approval: one usable page per original, across reader fingerprints.
 * A timeout record or an older reader version cannot keep retries alive. */
export async function durablePageCoverage(sql:Sql,originalHashes:string[],version:number){
 const hashes=[...new Set(originalHashes.filter(h=>/^[a-f0-9]{64}$/.test(h)))];
 if(!hashes.length)return 0;
 const rows=await sql.all(`SELECT original_hash,page,reading FROM reading_pages WHERE original_hash IN (${hashes.map(()=>'?').join(',')})`,...hashes);
 const pages=new Set<string>();
 for(const row of rows){
  if(!Number.isInteger(Number(row.page))||Number(row.page)<1||Number(row.page)>200)continue;
  let reading:any;try{reading=JSON.parse(row.reading);}catch{continue;}
  if(reading?.version===version&&reusableReading(reading))pages.add(row.original_hash+':'+Number(row.page));
 }
 return pages.size;
}
