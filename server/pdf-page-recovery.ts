import type {Sql} from './sql.js';
import {readingJson} from './reading-unicode.js';
import {pendingCoverage} from './reading-recovery-policy.js';
export type PageAttempt={attempts:number;at:string;reason:'timeout'|'inconclusive'|'reader_error'};
export function reusableReading(r:any){return !!r&&typeof r.text==='string'&&!!r.fields&&!r.awaitingOcr&&!r.problem&&!pendingCoverage(r)&&!r.transient&&!r.pageAttempt&&!r.warnings?.some((w:string)=>/indispon[íi]vel/i.test(w));}
/** Failed pages are scheduling metadata, never completed-page evidence. */
export function orderPendingPages(pages:number[],complementary:Set<number>,saved:Record<number,any>){
 return [...pages].sort((a,b)=>(saved[a]?.pageAttempt?.attempts||0)-(saved[b]?.pageAttempt?.attempts||0)||Number(complementary.has(a))-Number(complementary.has(b))||a-b);
}
export function failedPage(previous:any,error:unknown,at=new Date().toISOString()){
 const message=error instanceof Error?error.message:String(error);
 const reason:PageAttempt['reason']=/tempo|timeout|deadline|budget/i.test(message)?'timeout':/nenhum texto|sem texto|inconclus/i.test(message)?'inconclusive':'reader_error';
 return {version:4,text:'',fields:{},problem:'Página ainda não concluída.',method:'Tentativa de OCR de página',needsReview:true,incomplete:true,pageAttempt:{attempts:Math.min(100,Math.max(0,Number(previous?.pageAttempt?.attempts)||0)+1),at,reason}};
}
/** Never overwrite a useful saved page with failure metadata, including across instances. */
export async function saveReadingPage(sql:Sql,hash:string,fingerprint:string,page:number,reading:any){
 if(!reading.pageAttempt&&!reusableReading(reading))return;
 if(!Number.isInteger(page)||page<1||page>200)throw Error('Página inválida.');
 await sql.run("INSERT INTO reading_pages(original_hash,reader_fingerprint,page,reading,created) VALUES(?,?,?,?,?) ON CONFLICT(original_hash,reader_fingerprint,page) DO UPDATE SET reading=excluded.reading,created=excluded.created WHERE json_extract(reading_pages.reading,'$.pageAttempt') IS NOT NULL",hash,fingerprint,page,readingJson(reading),new Date().toISOString());
}

/** Keep successful observations for the same original and reader version across scheduling changes. */
export function savedReadingPages(rows:{page:number;reading:string;reader_fingerprint:string}[],fingerprint:string,version:number){
 const saved:Record<number,any>={};
 for(const row of rows){
  const page=Number(row.page);if(!Number.isInteger(page)||page<1||page>200)continue;
  let reading:any;try{reading=JSON.parse(row.reading);}catch{continue;}
  if(!reading||typeof reading!=='object')continue;
  const usable=reading.version===version&&reusableReading(reading);
  if(usable)saved[page]=reading;
  else if(reading.version===version&&!reusableReading(saved[page]||{problem:'absent'})&&reading.pageAttempt)saved[page]=reading;
 }
 return saved;
}
