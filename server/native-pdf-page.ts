import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fieldsFromLines,fieldsFromRows,mergeExtractedFields} from './processing-extract.js';
import {recoverTextFields} from './text-recovery.js';
import {positionedRows} from './table-reading.js';
import {withinBudget} from './ocr-budget.js';
import {readingJson} from './reading-unicode.js';
const require=createRequire(import.meta.url);
export const nativePageMethod='PDF — camada digital da página';
/** Read the actual, known page before OCR. No rendering, external service or
 * GLPI values; only selectable characters and their table coordinates. */
export async function readNativePdfPage(bytes:Buffer,page:number,deadline=Date.now()+5000){
 if(!bytes.length||bytes.length>20*1024*1024||bytes.subarray(0,5).toString()!=='%PDF-'||!Number.isInteger(page)||page<1||page>200||deadline<=Date.now())return null;
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const root=dirname(require.resolve('pdfjs-dist/package.json'));
 const loading=getDocument({data:new Uint8Array(bytes),useSystemFonts:false,standardFontDataUrl:join(root,'standard_fonts')+'/',cMapUrl:join(root,'cmaps')+'/',cMapPacked:true,wasmUrl:join(root,'wasm')+'/',verbosity:0});
 try{return await withinBudget(async()=>{
  const doc=await loading.promise;if(doc.numPages>200||page>doc.numPages)return null;
  const native=await doc.getPage(page),content=await native.getTextContent();
  let text='';for(const item of content.items as any[])if(typeof item.str==='string')text+=item.str+(item.hasEOL?'\n':' ');
  if(!text.trim()||text.length>500000)return null;
  const fields=fieldsFromLines(text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean));
  mergeExtractedFields(fields,fieldsFromRows(positionedRows(content.items as any[])));
  mergeExtractedFields(fields,recoverTextFields(text,fields));
  return JSON.parse(readingJson({version:4,text,fields,digitalFields:fields,method:nativePageMethod,nativeText:true,needsReview:false,incomplete:false,problem:'',pages:1}));
 },Math.max(1,Math.min(5000,deadline-Date.now())),()=>{void loading.destroy().catch(()=>{});});}
 catch{return null;}finally{await loading.destroy().catch(()=>{});}
}
