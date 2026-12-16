import {createHash} from 'node:crypto';
import {missingFieldEvidence} from './document-evidence.js';
import {sameRequestedValue} from './request-expectations.js';
import {plausibleFieldValue} from './field-plausibility.js';
import {fieldExcerpt} from './reading-guidance.js';
import {fieldsFromLines} from './processing-extract.js';
type Target={page:number;fields:string[];signature:string};
export const targetedReadingVersion=4;
/** No guessed crop, expected value or reference text is sent to OCR. */
export function targetedReadingTargets(name:string,reading:any,comparisons:any[],protectedFields:string[]=[],reader='ocr'):Target[]{
 if(reading.problem||reading.incomplete||reading.decorative||!/\.(pdf|png|jpe?g|webp|tiff?|bmp|gif)$/i.test(name))return [];
 const pages=new Map<number,Set<string>>();
 for(const c of comparisons){
  if(/^reference_/.test(c.reviewReason?.code||'')||['name_contained','qualified_name','party_unresolved'].includes(c.reviewReason?.code))continue;
  if(!['missing','review'].includes(c.status)||protectedFields.includes(c.field)||c.partlyMatches||['conflicting_values','trade_name','qualified_name','spreadsheet_calculation','invalid_identifier'].includes(c.reviewReason?.code))continue;
  const belongs=String(c.source||'').includes(name)||c.sourceDocuments?.includes(name)||!['not_sent','source_unidentified'].includes(missingFieldEvidence(c.field,[{name,text:reading.text||''}]).reason);
  if(!belongs)continue;
  const origins=[...(reading.fieldOrigins?.[c.field]||[]),...(reading.digitalFieldOrigins?.[c.field]||[])];
  const candidates=origins.map((o:any)=>o.page);
  if(!candidates.some(Number.isInteger)){
   // An excerpt already tied to another field can locate the same labelled
   // block. It locates a page; it does not confirm the new field.
   for(const hint of Object.values(reading.fieldOrigins||{}).flat() as any[])
    if(Number.isInteger(hint.page)&&typeof hint.excerpt==='string'&&fieldsFromLines(hint.excerpt.split(/\r?\n/))[c.field]?.some(v=>plausibleFieldValue(c.field,v)))candidates.push(hint.page);
  }
  if(!candidates.some(Number.isInteger)&&c.reviewReason?.code==='missing_provenance'&&reading.fields?.[c.field]?.some((v:string)=>plausibleFieldValue(c.field,v))&&Number.isInteger(reading.pages)&&reading.pages>1&&reading.pages<=200){
   // Legacy readings lost all page locators. Revisit the known complete
   // document progressively (the worker still reads at most two pages/cycle).
   for(let page=1;page<=reading.pages;page++)candidates.push(page);
  }
  if(!candidates.length&&(reading.pages===1||/\.(png|jpe?g|webp|bmp)$/i.test(name)))candidates.push(1);
  for(const page of candidates){
   if(!Number.isInteger(page)||page<1||page>200||reading.pages&&page>reading.pages)continue;
   if(!pages.has(page))pages.set(page,new Set());pages.get(page)!.add(c.field);
  }
 }
 return [...pages].sort(([a],[b])=>a-b).map(([page,keys])=>{
  const fields=[...keys].sort();
  const signature=createHash('sha256').update(JSON.stringify(reader==='ocr'?[targetedReadingVersion,page,fields]:[targetedReadingVersion,reader,page,fields])).digest('hex');
  return {page,fields,signature};
 }).filter(t=>!(reading.targetedAttempts||[]).some((a:any)=>a.signature===t.signature&&a.outcome!=='deferred'));
}
/** Failed rereads cannot erase saved text/fields. Only pending keys may gain evidence. */
export function mergeTargetedReading(previous:any,next:any,target:Target,at=new Date().toISOString()){
 const deferred=next.awaitingOcr||next.transient||/tempo|timeout|deadline/i.test(next.failureDetail||next.problem||'')||next.warnings?.some((w:string)=>/PaddleOCR indisponível/.test(w));
 const attempt={signature:target.signature,page:target.page,fields:target.fields,at,outcome:deferred?'deferred':next.problem||next.incomplete?'failed':'completed',reason:String(next.failureDetail||next.problem||(deferred?'Leitor indisponível nesta execução':next.incomplete?'Páginas ainda incompletas':!next.text?.trim()?'Página lida sem texto reconhecível':'')).slice(0,500),engine:next.ocrEngine||next.method||'não informado'};
 const usablePage=!deferred&&!next.problem&&!next.incomplete&&!!next.text?.trim();
 Object.assign(attempt,{textLength:usablePage?next.text.trim().length:0,textHash:usablePage?createHash('sha256').update(next.text).digest('hex'):null});
 const merged={...previous,targetedAttempts:[...(previous.targetedAttempts||[]),attempt]};
 if(deferred||next.problem||next.incomplete||!next.text?.trim())return merged;
 merged.fields={...previous.fields};merged.fieldOrigins={...previous.fieldOrigins};
 const accepted:string[]=[];
 for(const key of target.fields){
  const values=[...new Set<string>((next.fields?.[key]||[]).filter((v:string)=>plausibleFieldValue(key,v)))];
  if(values.length!==1)continue;
  const rawExisting=previous.fields?.[key]||[];
  const existing=rawExisting.filter((v:string)=>plausibleFieldValue(key,v));
  // Preserve conflicting observations; a reread is not a correction or human approval.
  if(existing.length&&!existing.some((v:string)=>sameRequestedValue(key,v,values[0])))continue;
  const excerpt=fieldExcerpt(next.text,values);
  if(!excerpt)continue;
  merged.fields[key]=existing.length?existing:values;
  if(rawExisting.length&&!existing.length)merged.targetedInvalidValues={...merged.targetedInvalidValues,[key]:rawExisting};
  merged.fieldOrigins[key]=[...(previous.fieldOrigins?.[key]||[]),{value:values[0],page:target.page,excerpt,method:'Releitura direcionada'}];
  // Only native PDF pipelines supply this flag. Selectable characters
  // retain their own provenance, independently of matching the GLPI reference.
  if(next.nativeText===true&&['Docling — estrutura do PDF','PDF — camada digital da página'].includes(next.method)&&!(previous.digitalFields?.[key]||[]).some((v:string)=>!sameRequestedValue(key,v,values[0]))){
   merged.digitalFields={...merged.digitalFields,[key]:values};
   merged.digitalFieldOrigins={...merged.digitalFieldOrigins,[key]:[...(previous.digitalFieldOrigins?.[key]||[]),{value:values[0],page:target.page,excerpt,reader:next.method}]};
  }
  accepted.push(key);
 }
 if(accepted.length)merged.targetedReadings=[...(previous.targetedReadings||[]),{page:target.page,fields:accepted,text:next.text,method:next.method,ocrEngine:next.ocrEngine,confidence:next.confidence,verifiedFields:next.verifiedFields,fieldConfidence:next.fieldConfidence}];
 // Original confidence, method, completion and approval flags are intentionally preserved.
 return merged;
}

/** Page coverage progress is separate from field agreement or contract approval. */
export function targetedCoverageProgress(reading:any){
 return new Set((reading.targetedAttempts||[]).filter((a:any)=>a.outcome==='completed'&&a.textLength>0&&/^[a-f0-9]{64}$/.test(a.textHash||'')).map((a:any)=>a.signature)).size;
}
