import {reusableReading} from './pdf-page-recovery.js';
import {fieldsFromLines} from './processing-extract.js';
import {recoverTextFields} from './text-recovery.js';
import {distinctRequestedValues,sameRequestedValue} from './request-expectations.js';
import {captureFieldOrigins} from './identity-evidence.js';

/** Successful pages of this original/version only; failed attempts never prove fields. */
export function cachedPageEvidence(rows:{page:number;reading:string}[],version:number,totalPages?:number){
 const pages=new Map<number,any[]>();
 for(const row of rows){
  const page=Number(row.page);
  if(!Number.isInteger(page)||page<1||page>200||totalPages&&page>totalPages)continue;
  let r:any;try{r=JSON.parse(row.reading);}catch{continue;}
  if(r?.version!==version||!reusableReading(r)||!r.text?.trim())continue;
  // Some older page records retained text but lost their parsed fields.
  // Recover only from that page, independently of any requested GLPI value.
  const parsed=fieldsFromLines(r.text.split(/\r?\n/));
  const recovered=recoverTextFields(r.text,{});
  const values:Record<string,string[]>={};
  for(const key of new Set([...Object.keys(r.fields||{}),...Object.keys(parsed),...Object.keys(recovered)]))
   values[key]=distinctRequestedValues(key,[...(r.fields?.[key]||[]),...(parsed[key]||[]),...(recovered[key]||[])]);
  if(!Object.keys(values).length)continue;
  const list=pages.get(page)||[];
  list.push({page,values,text:r.text,method:r.method,ocrEngine:r.ocrEngine,confidence:r.confidence,verifiedFields:r.verifiedFields,fieldConfidence:r.fieldConfidence});
  pages.set(page,list);
 }
 return [...pages.values()].flatMap(list=>{
  const candidates:Record<string,string[]>={};
  for(const r of list)for(const [key,values] of Object.entries(r.values))
   candidates[key]=distinctRequestedValues(key,[...(candidates[key]||[]),...(values as string[])]);
  // Conflicting observations of the same page cannot be selected for convenience.
  return list.map(r=>({...r,fields:Object.keys(r.values).filter(key=>candidates[key].length===1)}));
 });
}
/** Enriches location metadata only for values already adopted by the scoped reader. */
export function withCachedPageEvidence<T extends {fields:Record<string,string[]>;fieldOrigins?:Record<string,any[]>}>(reading:T,pages:ReturnType<typeof cachedPageEvidence>){
 const fieldOrigins=structuredClone(reading.fieldOrigins||{});
 for(const page of pages){
  const observed:Record<string,string[]>={};
  for(const key of page.fields){
   const values=reading.fields[key]||[];
   if(values.length===1&&page.values[key]?.length===1&&sameRequestedValue(key,values[0],page.values[key][0]))observed[key]=values;
  }
  captureFieldOrigins(fieldOrigins,observed,page.text,page.page);
 }
 return {...reading,fieldOrigins,pageReadings:pages};
}
