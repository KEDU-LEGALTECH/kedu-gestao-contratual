/** One bounded recovery of older OCR failures after a reader correction. */
export const deferredRecoveryVersion='v68-page-evidence-recovery';
/** A legacy completion flag cannot cancel an explicit list of unprocessed pages. */
export const pendingCoverage=(reading:any)=>reading?.incomplete===true||Array.isArray(reading?.pendingPages)&&reading.pendingPages.some((p:any)=>Number.isInteger(p)&&p>=1&&(!reading.pages||p<=reading.pages));
export function readingSnapshot(extracted:string){const reading=JSON.parse(extracted);return pendingCoverage(reading)?{...reading,incomplete:true}:reading;}
type CachedFile={bytes?:{length:number};byteLength?:number;problem?:string;extracted:string;name?:string};
/** Reader versions invalidate caches, not successful saved observations. */
export function needsReadingRecovery(file:CachedFile|undefined) {
 if(!file||(file.byteLength??file.bytes?.length??0)===0)return true;
 try{
  const r=JSON.parse(file.extracted);
  if(r.decorative===true||r.method==='Imagem decorativa')return false;
  // Trying again cannot read a format without a reader, such as a ZIP.
  if(/formato sem leitor/i.test(String(file.problem||r.problem||'')))return false;
  if(file.problem||r.problem||pendingCoverage(r)||r.transient)return true;
  // A complete reading with text but no recognized field gives the same result when
  // repeated; it goes to review instead of consuming retries. Only empty text is retried.
  return Object.keys(r.fields||{}).length===0&&!String(r.text||'').trim();
 }catch{return true;}
}
/** A temporary engine failure, or a host without OCR, must not destroy any usable previous extraction. */
export function preservePreviousReading(previous:string|undefined,next:{transient?:boolean;awaitingOcr?:boolean;problem?:string}) {
 if(!previous||!(next.transient||next.awaitingOcr))return false;
 try{const r=JSON.parse(previous);return !r.problem&&!!(r.text?.trim()||Object.keys(r.fields||{}).length);}catch{return false;}
}
/** A partial saved before the OCR marker existed must also reach the deferred worker. */
export function needsDeferredOcr(extracted:string) {
 try {const r=JSON.parse(extracted);return r.awaitingOcr===true||r.triageOnly===true||pendingCoverage(r);}catch{return false;}
}
/** Keep every previous observation while carrying the pending OCR work forward.
 * A complete reading is never downgraded just because this host lacks an engine. */
export function preservedOcrReading(previous:string,next:{awaitingOcr?:boolean}) {
 const r=JSON.parse(previous);
 return next.awaitingOcr===true&&r.incomplete===true&&!r.awaitingOcr
  ?JSON.stringify({...r,awaitingOcr:true}):previous;
}
