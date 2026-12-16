import {orderPendingPages,failedPage,reusableReading} from './pdf-page-recovery.js';
import { createRequire } from "node:module";
import {createHash} from 'node:crypto';
import { dirname,join,extname } from "node:path";
import PizZip from "pizzip";
import { DOMParser } from "@xmldom/xmldom";
import sharp from "sharp";
import { createWorker,PSM } from "tesseract.js";
import {registrationFieldsFromLines,validCnpj,type LocatedField} from './registration-reading.js';
import { createCanvas } from "@napi-rs/canvas";
import { fieldsFromLines,fieldsFromRows,mergeExtractedFields,norm,normalizeValue,extractProcessingFile } from "./processing-extract.js";
import {positionedRows} from './table-reading.js';
import {extractContractParties} from './contract-parties.js';
import { preflight } from "./documents.js";
import { readerVersion,validReadingRegion,cachedPdfPage,storePdfPage,type Reading,type ReadingRegion } from "./file-reading.js";
import { prepareImage } from "./image-input.js";
import {lacksVisibleContent} from "./image-content.js";
import {needsPdfOcr,pdfPageBudget} from './pdf-reading-policy.js';
import {recognizeWithPaddle,combineOcrFields,paddleConfigured,closePaddle} from './paddle-ocr.js';
import {withinBudget} from './ocr-budget.js';
import {readSpreadsheet,literalSpreadsheetIdentity} from './xlsx-reading.js';
import {recoverTextFields} from './text-recovery.js';
import {captureFieldOrigins,type FieldOrigin} from './identity-evidence.js';
const require=createRequire(import.meta.url);
const maxPages=30,maxPdfPages=200,maxText=500000;
const emptyEmbeddedImage='Imagem incorporada sem conteúdo legível (fundo, marca d’água ou área em branco), sem dados para ler: ';
function result(text:string,method:string,ocr=false,confidence?:number,pages=1):Reading {
 text=text.normalize("NFC").replace(/\x00/g,"");
 if(text.length>maxText)throw Error("Documento excede 500 mil caracteres; separe em partes.");
 const fields=fieldsFromLines(text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean));
 return {version:readerVersion,text,fields:{...fields,...recoverTextFields(text,fields)},method,confidence,pages,needsReview:ocr && !!text.trim(),problem:text.trim()?"":"Nenhum texto legível foi reconhecido. Confira se o arquivo está em branco, desfocado ou cortado."};
}
async function ocrSession() {
 const language=require("@tesseract.js-data/por");
 const worker=await createWorker("por",1,{langPath:language.langPath,gzip:true,cacheMethod:"none",errorHandler:()=>{}});
 return worker;
}
async function recognizeImage(worker:Awaited<ReturnType<typeof ocrSession>>,png:Buffer) {
 const original=await worker.recognize(png);
 const enhanced=await sharp(png).grayscale().normalize().sharpen().png().toBuffer();
 const retry=await worker.recognize(enhanced);
 const data=retry.data.text.trim()&&retry.data.confidence>original.data.confidence?retry.data:original.data;
 const fields=(text:string)=>fieldsFromLines(text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean));
 const first=fields(original.data.text),second=fields(retry.data.text);
 const verifiedFields=Math.min(original.data.confidence,retry.data.confidence)>=85?Object.keys(first).filter(key=>first[key].length===1&&second[key]?.length===1&&norm(first[key][0])===norm(second[key][0])):[];
 const other=data===original.data?retry.data:original.data;
 const {complementaryOcrFields}=await import('./reading-policy.js');
 const {inputLabels}=await import('./processing-extract.js');
 const recovered=complementaryOcrFields(fields(data.text),fields(other.text),other.confidence);
 const extra=Object.entries(recovered).map(([key,values])=>`${inputLabels[key]||key}: ${values[0]}`).join('\n');
 return {...data,text:data.text+(extra?'\n'+extra:''),verifiedFields};
}
async function registrationRegions(worker:Awaited<ReturnType<typeof ocrSession>>,png:Buffer){
 const m=await sharp(png).metadata(),width=m.width!,height=m.height!,found:LocatedField[]=[];
 const transcripts:string[]=[];
 for(const mode of [PSM.SPARSE_TEXT,PSM.AUTO]){
  await worker.setParameters({tessedit_pageseg_mode:mode});
  const {data}=await worker.recognize(await sharp(png).resize({width:2800}).png().toBuffer(),{}, {text:true,blocks:true});
  for(const match of data.text.matchAll(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g))if(validCnpj(match[0]))found.push({key:'cnpj',value:match[0],confidence:data.confidence,excerpt:match[0]});
  for(const block of data.blocks||[])for(const p of block.paragraphs)for(const line of p.lines)for(const word of line.words)if(validCnpj(word.text))found.push({key:'cnpj',value:word.text,confidence:word.confidence,excerpt:line.text.trim()});
  transcripts.push(data.text.trim());
 }
 await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK});
 try{
  for(let band=0;band<6;band++)for(const rotation of [0,2]){
   const top=Math.floor(height*(.08+band*.08)),cropHeight=Math.min(height-top,Math.floor(height*.15));
   const crop=await sharp(png).extract({left:Math.floor(width*.04),top,width:Math.floor(width*.90),height:cropHeight}).resize({width:3200}).rotate(rotation,{background:'white'}).grayscale().normalize().threshold(145).png().toBuffer();
   const {data}=await worker.recognize(crop,{}, {text:true,blocks:true});
   const lines=data.blocks?.flatMap(b=>b.paragraphs.flatMap(p=>p.lines))||[];
   found.push(...registrationFieldsFromLines(lines));
   for(const line of lines)for(const word of line.words)if(validCnpj(word.text))found.push({key:'cnpj',value:word.text,confidence:word.confidence,excerpt:line.text.trim()});
   transcripts.push(data.text.trim());
  }
 }finally{await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});}
 const fields:Record<string,string[]>={},verifiedFields:string[]=[];
 for(const key of new Set(found.map(f=>f.key))){
  const candidates=found.filter(f=>f.key===key&&f.confidence>=(key==='cnpj'?60:80));
  const distinct=[...new Set(candidates.map(f=>normalizeValue(key,f.value)))];
  if(distinct.length){fields[key]=distinct;if(distinct.length===1&&candidates.filter(f=>f.confidence>=85).length>=2)verifiedFields.push(key);}
 }
 if(['rua','numero','bairro'].every(key=>fields[key]?.length===1)){
  fields.endereco=[fields.rua[0]+', '+fields.numero[0]+', '+fields.bairro[0]];
  if(['rua','numero','bairro'].every(key=>verifiedFields.includes(key)))verifiedFields.push('endereco');
 }
 return {fields,verifiedFields,text:transcripts.join('\n\n')};
}
async function registrationPdfBlocks(worker:Awaited<ReturnType<typeof ocrSession>>,png:Buffer){
 const meta=await sharp(png).metadata(),found:LocatedField[]=[],texts:string[]=[];
 await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK});
 try{for(const fraction of [.10,.24,.38,.52]){
  const top=Math.floor(meta.height!*fraction),height=Math.min(meta.height!-top,Math.floor(meta.height!*.25));
  const crop=await sharp(png).extract({left:Math.floor(meta.width!*.02),top,width:Math.floor(meta.width!*.96),height}).resize({width:3000}).grayscale().normalize().png().toBuffer();
  const {data}=await worker.recognize(crop,{}, {text:true,blocks:true});texts.push(data.text);
  found.push(...registrationFieldsFromLines(data.blocks?.flatMap(b=>b.paragraphs.flatMap(p=>p.lines))||[]));
  for(const m of data.text.matchAll(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g))if(validCnpj(m[0]))found.push({key:'cnpj',value:m[0],confidence:data.confidence,excerpt:m[0]});
 }}finally{await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});}
 const fields:Record<string,string[]>={},verifiedFields:string[]=[],fieldConfidence:Record<string,number>={};
 for(const f of found.filter(f=>f.confidence>=80))mergeExtractedFields(fields,{[f.key]:[f.value]});
 for(const [key,values] of Object.entries(fields))if(values.length===1&&found.filter(f=>f.key===key&&f.confidence>=85&&normalizeValue(key,f.value)===normalizeValue(key,values[0])).length>=2)verifiedFields.push(key);
 for(const key of verifiedFields)fieldConfidence[key]=found.filter(f=>f.key===key&&f.confidence>=85).map(f=>f.confidence).sort((a,b)=>b-a)[1];
 return {fields,verifiedFields,fieldConfidence,text:texts.join('\n\n')};
}
async function enterpriseNameRegion(worker:Awaited<ReturnType<typeof ocrSession>>,bytes:Buffer){
 const png=await sharp(bytes,{limitInputPixels:24000000}).rotate().flatten({background:'white'}).resize({width:2800}).png().toBuffer();
 const m=await sharp(png).metadata();await worker.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
 try{
  const {data}=await worker.recognize(png,{}, {text:true,blocks:true});
  const lines=data.blocks?.flatMap(b=>b.paragraphs.flatMap(p=>p.lines))||[];
  for(let i=0;i<lines.length-1;i++){
   if(!/^nome empresarial\W*$/i.test(norm(lines[i].text)))continue;
   const next=lines[i+1],b=next.bbox;
   if(b.y0<lines[i].bbox.y0||b.y0-lines[i].bbox.y1>100||next.words.length<2)continue;
   const left=Math.max(0,b.x0-8),top=Math.max(0,b.y0-8),width=Math.min(m.width!-left,b.x1-b.x0+16),height=Math.min(m.height!-top,b.y1-b.y0+16);
   const crop=await sharp(png).extract({left,top,width,height}).resize({width:1800}).png().toBuffer();
   const readings=[];await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_LINE});
   for(const threshold of [100,130]){const r=await worker.recognize(await sharp(crop).grayscale().normalize().threshold(threshold).extend({top:25,bottom:25,left:25,right:25,background:'white'}).png().toBuffer());readings.push(r.data);}
   const value=readings[0].text.trim().replace(/^[|\s]+|[|\s]+$/g,'');
   if(readings.every(r=>r.confidence>=85&&norm(r.text.trim().replace(/^[|\s]+|[|\s]+$/g,''))===norm(value))&&/^[\p{L}\s&.'-]{5,180}$/u.test(value))return value;
  }
 }finally{await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});}
 return null;
}
async function image(bytes:Buffer,name='') {
 bytes=await prepareImage(bytes);
 const source=sharp(bytes,{limitInputPixels:24000000,failOn:"error"}),meta=await source.metadata();
 if(!meta.width || !meta.height)throw Error("Imagem inválida.");
 const count=meta.pages||1;if(count>maxPages)throw Error("Imagem contém mais de 30 páginas ou quadros; separe o arquivo.");
 const worker=await ocrSession();const texts:string[]=[],scores:number[]=[],verified:string[][]=[];let registration:Awaited<ReturnType<typeof registrationRegions>>|undefined,enterpriseName:string|null=null;
 try {
  for(let page=0;page<count;page++) {
   const png=await sharp(bytes,{page,pages:1,limitInputPixels:24000000}).rotate().flatten({background:"white"}).resize({width:2200,height:3000,fit:"inside",withoutEnlargement:false}).png().toBuffer();
   const data=await recognizeImage(worker,png);texts.push(data.text);scores.push(data.confidence);verified.push(data.verifiedFields);
   if(count===1&&/cart[aã]o.*cnpj|cadastro nacional da pessoa jur[ií]dica/i.test(name+'\n'+data.text))registration=await registrationRegions(worker,await sharp(bytes,{limitInputPixels:24000000}).rotate().flatten({background:'white'}).png().toBuffer());
   else if(count===1&&/contrato social|requerimento de empres[aá]rio/i.test(name+'\n'+data.text))enterpriseName=await enterpriseNameRegion(worker,bytes);
  }
 }finally{await worker.terminate();}
 const reading=result(texts.join("\n\n"),"OCR de imagem",true,Math.min(...scores),count);
 if(registration){reading.fields=registration.fields;reading.text+='\n\nLEITURA DOS BLOCOS DO CARTÃO CNPJ\n'+registration.text;reading.method='OCR de imagem e blocos cadastrais';}
 if(enterpriseName){reading.fields.razaoSocial=[enterpriseName];reading.text+='\n\nNOME EMPRESARIAL — RELEITURA DO BLOCO\n'+enterpriseName;verified[0].push('razaoSocial');}
 let verifiedFields=registration?registration.verifiedFields:count===1?verified[0]:[];
 const operations=new Set<string>();let paddleUsed=false;
 for(let page=0;page<count;page++){
  const png=await sharp(bytes,{page,pages:1,limitInputPixels:24000000}).rotate().flatten({background:'white'}).resize({width:2200,height:3000,fit:'inside',withoutEnlargement:true}).png().toBuffer();
  const paddle=await recognizeWithPaddle(png);if(!paddle)continue;
  paddleUsed=true;for(const operation of paddle.operations)operations.add(operation);
  const combined=combineOcrFields(reading.fields,verifiedFields,paddle);
  reading.fields=combined.fields;verifiedFields=count===1?combined.verifiedFields:[];
  reading.text+='\n\nLEITURA ADICIONAL — PADDLEOCR / OPENCV\n'+combined.text;
 }
 if(paddleUsed)reading.method+=' + PaddleOCR / OpenCV';
 return {...reading,verifiedFields,ocrEngine:paddleUsed?'Tesseract + PaddleOCR PP-OCRv5':'Tesseract',preprocessing:[...operations],warnings:paddleConfigured()&&!paddleUsed?['PaddleOCR indisponível nesta tentativa; leitura alternativa preservada.']:[]};
}
type PdfReadingOptions={deadline?:number;savedPages?:Record<number,Reading>;savePage?:(page:number,reading:Reading)=>void};
async function pdf(bytes:Buffer,progress?:(reading:Reading)=>void,nativeOnly=false,layerOnly=false,name='',options:PdfReadingOptions={}) {
 const {getDocument,OPS}=await import("pdfjs-dist/legacy/build/pdf.mjs");
 const root=dirname(require.resolve("pdfjs-dist/package.json"));
 const loading=getDocument({data:new Uint8Array(bytes),useSystemFonts:false,standardFontDataUrl:join(root,"standard_fonts")+"/",cMapUrl:join(root,"cmaps")+"/",cMapPacked:true,wasmUrl:join(root,"wasm")+"/",verbosity:0});
 let document:any,worker:Awaited<ReturnType<typeof ocrSession>>|undefined;
 try {
  document=await loading.promise;
  if(document.numPages>maxPdfPages)throw Error("PDF contém mais de 200 páginas. Separe o arquivo; nenhuma página foi ignorada na aprovação.");
  const texts:string[]=[],digitalTexts:string[]=[],scores:number[]=[],verified:string[][]=[];
  const tableFields:Record<string,string[]>={},ocrFields:Record<string,string[]>={},digitalFields:Record<string,string[]>={};
  const fieldOrigins:Record<string,FieldOrigin[]>={},fieldConfidence:Record<string,number>={};
  const completedPages=new Set<number>();
  const pendingPages:number[]=[],unreadPages:number[]=[],warnings:string[]=[],complementary=new Set<number>();let usedOcr=false,paddleUsed=false;
  const originalHash=createHash('sha256').update(bytes).digest('hex');
  const snapshot=(partial=false):Reading=>{
   const reading=result(texts.join('\n\n'),usedOcr?'PDF com OCR':'Texto do PDF',usedOcr,scores.length?Math.min(...scores):undefined,document.numPages);
   // A page the reader could not finish does not show that the file is blank.
   return {...reading,problem:reading.problem&&unreadPages.length?`Não foi possível concluir a leitura da(s) página(s) ${unreadPages.join(', ')}. Isso não indica, por si só, que o arquivo esteja em branco.`:reading.problem,fields:mergeExtractedFields(mergeExtractedFields(reading.fields,tableFields),ocrFields),completedPages:[...completedPages].sort((a,b)=>a-b),pendingPages:Array.from({length:document.numPages},(_,i)=>i+1).filter(n=>!completedPages.has(n)),fieldOrigins:structuredClone(fieldOrigins),fieldConfidence:{...fieldConfidence},tableFields,digitalFields:structuredClone(digitalFields),verifiedFields:document.numPages===1&&verified.length===1?verified[0]:[],incomplete:partial||completedPages.size<document.numPages,needsReview:partial||usedOcr||unreadPages.length>0,warnings:[...warnings,...(unreadPages.length?['Páginas com leitura inconclusiva: '+unreadPages.join(', ')+'.']:[])],ocrEngine:usedOcr?(paddleUsed?'PaddleOCR / OpenCV (Tesseract quando necessário)':'Tesseract'):undefined};
  };
  // Read EVERY digital page before spending the OCR budget. A scan on page 1
  // must not hide the selectable fields on later pages if the deadline expires.
  for(let n=1;n<=document.numPages;n++) {
   const page=await document.getPage(n),content=await page.getTextContent();
   let text="";
   for(const item of content.items as any[])if(typeof item.str==="string")text+=item.str+(item.hasEOL?"\n":" ");
   digitalTexts.push(text);
   mergeExtractedFields(tableFields,fieldsFromRows(positionedRows(content.items as any[])));
   texts.push(text);
   const nativeFields=fieldsFromLines(text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean));
   mergeExtractedFields(digitalFields,{...nativeFields,...recoverTextFields(text,nativeFields)});
   mergeExtractedFields(digitalFields,tableFields);
   for(const party of extractContractParties(text))mergeExtractedFields(digitalFields,{cnpj:[party.cnpj],razaoSocial:[party.name]});
   captureFieldOrigins(fieldOrigins,digitalFields,text,n);
   const operators=await page.getOperatorList();
   const hasImage=operators.fnArray.some((op:number)=>[OPS.paintImageXObject,OPS.paintInlineImageXObject,OPS.paintImageXObjectRepeat,OPS.paintInlineImageXObjectGroup,OPS.paintImageMaskXObject,OPS.paintImageMaskXObjectRepeat,OPS.paintImageMaskXObjectGroup].includes(op));
   const basePage=page.getViewport({scale:1});
   const needsOcr=hasImage?needsPdfOcr(text,operators,OPS,basePage.width*basePage.height):text.trim().length<40;
   if(needsOcr) {
    if(layerOnly)unreadPages.push(n);
    else{
     if(nativeOnly)throw Error(`Este PDF ainda precisa de OCR: página ${n}, ${text.trim().length} caracteres digitais.`);
     pendingPages.push(n);
     // A page whose text layer is already substantial only gets complementary OCR (logos, stamps, backgrounds).
     if(text.replace(/\s+/g,' ').trim().length>=600&&!/[� ]/.test(text))complementary.add(n);
    }
   }
   if(!needsOcr)completedPages.add(n);
   page.cleanup();
   if(texts.join('\n').length>maxText)throw Error('PDF excede o limite de texto; separe em partes.');
   progress?.({...snapshot(true),warnings:[`Camada digital: ${n} de ${document.numPages} páginas. OCR ainda não concluído.`]});
  }
  // Pages without a usable text layer first; complementary OCR uses what time is left.
  pendingPages.splice(0,pendingPages.length,...orderPendingPages(pendingPages,complementary,options.savedPages||{}));
  const required=pendingPages.filter(n=>!complementary.has(n)).length;
  const deadline=Math.min(Date.now()+140000,options.deadline??Infinity);
  const appendOcrText=(page:number,ocrText:string,confidence?:number)=>{
   const tokens=(text:string)=>text.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().match(/[a-z0-9]+/g)||[];
   const text=texts[page-1],digital=new Set(tokens(text));
   if(!text.trim()||tokens(ocrText).some(token=>!digital.has(token))){
    usedOcr=true;texts[page-1]=text.trim()?text+'\n'+ocrText:ocrText;
    if(confidence!==undefined)scores.push(confidence);
   }
  };
  for(let index=0;index<pendingPages.length;index++){
   const n=pendingPages[index],registrationPage=/cart[aã]o|cnpj/i.test(name)||/cadastro nacional|comprovante de inscri|situa[çc][ãa]o cadastral/i.test(digitalTexts[pendingPages[index]-1]||''),budget=pdfPageBudget(deadline-Date.now(),registrationPage,!!options.savedPages?.[n]?.pageAttempt);
   const cached=options.savedPages?options.savedPages[n]:cachedPdfPage(originalHash,n);
   if(cached&&reusableReading(cached)){
    Object.assign(fieldConfidence,cached.fieldConfidence||{});
    if(cached.fieldOrigins){
     for(const [field,origins] of Object.entries(cached.fieldOrigins))(fieldOrigins[field]??=[]).push(...origins);
    }else captureFieldOrigins(fieldOrigins,cached.fields,cached.text,n);
    mergeExtractedFields(ocrFields,cached.fields);verified.push(cached.verifiedFields||[]);
    appendOcrText(n,cached.text,cached.confidence);
    if(cached.ocrEngine?.includes('Paddle'))paddleUsed=true;
    completedPages.add(n);progress?.(snapshot(true));continue;
   }
   if(budget<2000){if(complementary.has(n))warnings.push(`Página ${n}: texto digital mantido; OCR complementar não executado por tempo.`);else unreadPages.push(n);continue;}
   const page=await document.getPage(n);
   const pageStarted=Date.now();let blockFields:Record<string,string[]>={},pageOcrFields:Record<string,string[]>={},pageConfidence:Record<string,number>={};
   let active=true;
   try {
    await withinBudget(async()=>{
    const base=page.getViewport({scale:1});
    const retry=!!cached?.pageAttempt;
    const scale=Math.min(retry?2:2.5,(retry?2400:3200)/Math.max(base.width,base.height));
    if(!Number.isFinite(scale) || scale<=0)throw Error("Dimensão de página inválida.");
    const viewport=page.getViewport({scale});
    const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
    await page.render({canvas:canvas as any,canvasContext:canvas.getContext("2d") as any,viewport}).promise;
    if(!active)throw Error('Leitura cancelada.');
    const png=canvas.toBuffer('image/png');
    // Only a fully rendered, uniformly white page is complete without OCR.
    // Do not infer blankness from an empty OCR result or a low average contrast.
    const pixels=await sharp(png).flatten({background:'white'}).grayscale().stats();
    if(!digitalTexts[n-1].trim()&&pixels.channels[0].min===255&&pixels.channels[0].max===255){
     const blank:Reading={version:readerVersion,text:'',fields:{},problem:'',method:'P\u00e1gina PDF em branco \u2014 verificada por renderiza\u00e7\u00e3o integral',needsReview:false,pages:1};
     completedPages.add(n);if(options.savePage)options.savePage(n,blank);else storePdfPage(originalHash,n,blank);
     warnings.push(`P\u00e1gina ${n}: renderiza\u00e7\u00e3o integral sem conte\u00fado vis\u00edvel.`);return;
    }
    const paddle=await recognizeWithPaddle(png,Math.min(retry?85000:50000,budget*.85));
    if(!active)throw Error('Leitura cancelada.');
    const combined=paddle?combineOcrFields({},[],paddle):null;
    const confident=paddle&&paddle.passes.every(pass=>pass.filter(b=>b.confidence>=85).map(b=>b.text).join(' ').length>=80);
    // Two agreeing Paddle/OpenCV passes are the primary reader. Tesseract is
    // an independent fallback only when the page remains weak or unstructured.
    let recognition:{data:{text:string;confidence:number;verifiedFields:string[]}};
    if(combined&&confident){
     recognition={data:{text:combined.text,confidence:Math.min(...paddle!.passes.map(pass=>pass.reduce((s,b)=>s+b.confidence,0)/Math.max(1,pass.length))),verifiedFields:combined.verifiedFields}};
    }else{worker??=await ocrSession();if(!active){void worker.terminate();worker=undefined;throw Error('Leitura cancelada.');}recognition={data:await recognizeImage(worker,png)};}
    if(!active)throw Error('Leitura cancelada.');
    if(paddle){
     const combined=combineOcrFields(fieldsFromLines(recognition.data.text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)),recognition.data.verifiedFields,paddle);
     mergeExtractedFields(pageOcrFields,combined.fields);mergeExtractedFields(ocrFields,combined.fields);recognition.data.text+='\n'+combined.text;recognition.data.verifiedFields=combined.verifiedFields;paddleUsed=true;
    }
    if(/cadastro nacional|comprovante de inscri|situa[çc][ãa]o cadastral/i.test(digitalTexts[n-1]+' '+recognition.data.text)&&!fieldsFromLines(recognition.data.text.split(/\r?\n/)).cnpj?.some(validCnpj)&&budget-(Date.now()-pageStarted)>12000){
     worker??=await ocrSession();const blocks=await registrationPdfBlocks(worker,png);
     if(!active)throw Error('Leitura cancelada.');pageConfidence=blocks.fieldConfidence;Object.assign(fieldConfidence,pageConfidence);blockFields=blocks.fields;mergeExtractedFields(ocrFields,blockFields);
     recognition.data.text+='\n\nBLOCOS DO CARTAO CNPJ\n'+blocks.text;
     recognition.data.verifiedFields=[...new Set([...recognition.data.verifiedFields,...blocks.verifiedFields])];
     captureFieldOrigins(fieldOrigins,blockFields,recognition.data.text,n);
    }
    if(recognition.data.text.trim()){
     captureFieldOrigins(fieldOrigins,fieldsFromLines(recognition.data.text.split(/\r?\n/)),recognition.data.text,n);
     completedPages.add(n);
     const pageResult=result(recognition.data.text,'OCR de página PDF',true,recognition.data.confidence);
     const origins:Record<string,FieldOrigin[]>={};
     captureFieldOrigins(origins,blockFields,recognition.data.text,n);
     captureFieldOrigins(origins,fieldsFromLines(recognition.data.text.split(/\r?\n/)),recognition.data.text,n);
     const reading={...pageResult,fields:mergeExtractedFields(pageOcrFields,blockFields),fieldOrigins:origins,fieldConfidence:pageConfidence,verifiedFields:recognition.data.verifiedFields,ocrEngine:paddle?'PaddleOCR / OpenCV':'Tesseract'};
     if(options.savePage){if(paddle||!paddleConfigured())options.savePage(n,reading);}
     else storePdfPage(originalHash,n,reading);
     appendOcrText(n,recognition.data.text,recognition.data.confidence);
    }
    verified.push(recognition.data.verifiedFields);
    if(!recognition.data.text.trim())throw Error(`Página ${n}: nenhum texto legível encontrado. Confira a digitalização.`);
    },budget,()=>{active=false;void worker?.terminate();worker=undefined;closePaddle();});
   }catch(error:any){
    // Persist the failed attempt so another page gets priority in the next bounded pass.
    if(options.savePage)options.savePage(n,failedPage(cached,error));
    if(complementary.has(n)){warnings.push(`Página ${n}: texto digital mantido; OCR complementar não concluído (${error.message||'leitura inconclusiva'}).`);}
    else{unreadPages.push(n);warnings.push(`Página ${n}: ${error.message||'leitura inconclusiva'}`);}
   }
   finally{page.cleanup();}
   if(texts.join("\n").length>maxText)throw Error("PDF excede o limite de texto; separe em partes.");
   progress?.(snapshot(true));
  }
  return snapshot();
 }catch(e:any){if(e?.name==="PasswordException")throw Error("PDF protegido por senha. Envie uma cópia acessível para análise.");throw e;}
 finally{await worker?.terminate();await loading.destroy();}
}
/** Reuses native text only after checking every page; never returns a partial substitute. */
export async function readNativePdf(bytes:Buffer):Promise<Reading> {return pdf(bytes,undefined,true);}
/** This is evidence for individual digital fields, never proof that scanned regions were read. */
export async function readPdfDigitalLayer(bytes:Buffer):Promise<Reading> {return pdf(bytes,undefined,false,true);}
function xml(source:string) {
 if(/<!DOCTYPE|<!ENTITY/i.test(source))throw Error("XML com entidades não suportado.");
 return new DOMParser({onError:()=>{throw Error("XML inválido.");}}).parseFromString(source,"application/xml");
}
async function office(bytes:Buffer,name:string,progress?:(reading:Reading)=>void,identification=false) {
 preflight(bytes);const zip=new PizZip(bytes),extension=extname(name).toLowerCase();
 for(const f of Object.values(zip.files))if(/vbaProject|embeddings|activeX/i.test(f.name))throw Error("Arquivo com conteúdo ativo requer conferência manual.");
 let text="",formulaCount=0,sheet:ReturnType<typeof readSpreadsheet>|undefined;
 if(extension===".odt") {
  const entry=zip.file("content.xml");if(!entry)throw Error("ODT inválido.");
  const doc=xml(entry.asText());text=Array.from(doc.getElementsByTagNameNS("urn:oasis:names:tc:opendocument:xmlns:text:1.0","p")).map(p=>p.textContent||"").join("\n");
 }else if(extension===".pptx") {
  const slides=Object.values(zip.files).filter(f=>/^ppt\/slides\/slide\d+\.xml$/.test(f.name)).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  if(!slides.length || slides.length>maxPages)throw Error("PPTX inválido ou acima de 30 slides.");
  text=slides.map(f=>Array.from(xml(f.asText()).getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main","p")).map(p=>p.textContent||"").join("\n")).join("\n\n");
 }else {
  sheet=readSpreadsheet(zip);
  text=sheet.text;formulaCount=sheet.formulaCount;
 }
 // Office containers can have image-only or hidden areas that plain text extraction misses.
 const incomplete=text.length>maxText;
 if(incomplete)text=text.slice(0,maxText).replace(/\n[^\n]*$/,'');
 const native={...result(text,extension.slice(1).toUpperCase()),needsReview:!!text.trim(),incomplete,warnings:[...(incomplete?['Leitura parcial: o documento excedeu o limite de texto. O trecho já lido foi preservado; envie o restante em partes para concluir a conferência.']:[]),...(formulaCount?[`${formulaCount} célula(s) com fórmulas foram omitidas da extração. As fórmulas não foram executadas e seus resultados salvos não foram adotados${sheet&&Object.keys(sheet.calculatedFields).length?'; os resultados salvos aparecem separados apenas para conferência':''}. Confira a planilha original; para analisar os resultados, envie uma cópia com valores conferidos.`]:[]),...(sheet?.hiddenSheets.length?[`Aba(s) oculta(s) não usadas para identificar campos: ${sheet.hiddenSheets.join(', ')}. O texto delas aparece abaixo para consulta.`]:[])],formulaCount};
 if(identification)return {...native,text:native.text.slice(0,10000),fields:{}};
 if(sheet)native.fields=sheet.fields;
 const embedded=Object.values(zip.files).filter(f=>/^(?:Pictures|ppt\/media|xl\/media)\/.+\.(png|jpe?g|webp|bmp|tiff?)$/i.test(f.name));
 if(embedded.length>30)throw Error('Arquivo contém mais de 30 imagens. Divida o documento.');
 const digitalFields=structuredClone(native.fields);let usedOcr=false;
 for(const entry of embedded){
  const data=entry.asNodeBuffer(),meta=await sharp(await prepareImage(data),{limitInputPixels:24000000}).metadata();
  if(!meta.width||!meta.height||meta.width*meta.height<60000||meta.height<100||meta.width<150)continue;
  progress?.({...native,digitalFields,needsReview:true,incomplete:true});
  const read=await image(data,entry.name);usedOcr=true;
  if(read.problem&&await lacksVisibleContent(data))native.warnings.push(emptyEmbeddedImage+entry.name);
  else if(read.problem){native.incomplete=true;native.warnings.push('Imagem incorporada não pôde ser lida: '+entry.name);}
  else{mergeExtractedFields(native.fields,read.fields);native.text+='\n\nIMAGEM INCORPORADA: '+entry.name+'\n'+read.text;native.problem='';}
  if(native.text.length>maxText)throw Error('Arquivo excede o limite de texto. Divida o documento.');
 }
 const literal=sheet?literalSpreadsheetIdentity(zip):undefined;
 return {...native,digitalFields,...(literal?{literalIdentityFields:literal.fields,literalIdentityOrigins:literal.origins}:{}),...(sheet&&Object.keys(sheet.calculatedFields).length?{calculatedFields:sheet.calculatedFields}:{}),needsReview:native.needsReview||usedOcr,method:native.method+(usedOcr?' com OCR':'')};
}
async function loadPdf(bytes:Buffer) {
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const root=dirname(require.resolve('pdfjs-dist/package.json'));
 return getDocument({data:new Uint8Array(bytes),useSystemFonts:false,standardFontDataUrl:join(root,'standard_fonts')+'/',cMapUrl:join(root,'cmaps')+'/',cMapPacked:true,wasmUrl:join(root,'wasm')+'/',verbosity:0});
}
/** Type identification from the digital text of one page; null when the page has too little text. */
async function identificationText(page:any):Promise<Reading|null> {
 const content=await page.getTextContent();
 const text=content.items.map((item:any)=>'str' in item?item.str+(item.hasEOL?'\n':' '):'').join('').trim().slice(0,10000);
 return text.length>=80?{version:readerVersion,text,fields:{},problem:'',method:'Identificação por texto do PDF',needsReview:false}:null;
}
export async function readDocumentRegion(bytes:Buffer,name:string,region:ReadingRegion):Promise<Reading> {
 if(!validReadingRegion(region)||bytes.length>20*1024*1024)throw Error('Região inválida ou arquivo maior que 20 MB.');
 let png:Buffer;
 if(/\.pdf$/i.test(name)) {
  const loading=await loadPdf(bytes);
  try {
   const document=await loading.promise;
   if(document.numPages>maxPdfPages||region.page>document.numPages)throw Error('Página indisponível. Use um PDF com até 200 páginas.');
   const page=await document.getPage(region.page);
   if(region.identification){
    const found=await identificationText(page);
    if(found)return found;
   }
   const base=page.getViewport({scale:1});
   const viewport=page.getViewport({scale:Math.min(3,3200/Math.max(base.width,base.height))});
   const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
   await page.render({canvas:canvas as any,canvasContext:canvas.getContext('2d') as any,viewport}).promise;
   png=canvas.toBuffer('image/png');
  } finally {await loading.destroy();}
 } else {
  if(!/\.(png|jpe?g|webp|tiff?|bmp|gif)$/i.test(name))throw Error('Selecione um PDF ou imagem.');
  png=await sharp(await prepareImage(bytes),{limitInputPixels:24000000,page:region.page-1,pages:1}).rotate().flatten({background:'#fff'}).png().toBuffer();
 }
 const metadata=await sharp(png).metadata(),width=metadata.width!,height=metadata.height!;
 const left=Math.floor(region.x*width),top=Math.floor(region.y*height);
 const section=await sharp(png).extract({left,top,width:Math.min(width-left,Math.max(1,Math.round(region.width*width))),height:Math.min(height-top,Math.max(1,Math.round(region.height*height)))}).png().toBuffer();
 // Materialize the crop: sharp otherwise applies a 90/270° rotation before
 // extract(), making a valid portrait crop exceed the rotated dimensions.
 const cropped=await sharp(section).rotate(region.rotation).resize({width:2400,height:2400,fit:'inside'}).png().toBuffer();
 const reading=await image(cropped);
 return {...reading,needsReview:true,method:'OCR de região',warnings:[`Trecho da página ${region.page}. Resultado auxiliar: confira no original antes de corrigir qualquer campo.`]};
}
export async function readDocument(bytes:Buffer,name:string,progress?:(reading:Reading)=>void,identification=false,options:PdfReadingOptions={}):Promise<Reading> {
 const extension=extname(name).toLowerCase();
 if(extension==='.docx'){
  const native=extractProcessingFile(bytes,name);
  if(native.problem&&native.problem!=='O documento está vazio ou contém apenas imagens.')return {...native,version:readerVersion,method:'DOCX',needsReview:false};
  const zip=new PizZip(bytes),images=Object.values(zip.files).filter(f=>/^word\/media\/.+\.(png|jpe?g|webp|bmp|tiff?)$/i.test(f.name));
  const digitalFields=structuredClone(native.fields),fields=structuredClone(native.fields),texts=[native.text],warnings:string[]=[];
  if(images.length>30)throw Error('Word contém mais de 30 imagens. Divida o documento para leitura completa.');
  let usedOcr=false,incomplete=false;
  for(const entry of images){
   const data=entry.asNodeBuffer(),meta=await sharp(await prepareImage(data),{limitInputPixels:24000000}).metadata();
   if(!meta.width||!meta.height)continue;
   if(meta.width*meta.height<60000||meta.height<100||meta.width<150)continue;
   usedOcr=true;
   const reading=await image(data,entry.name);
   if(reading.problem&&await lacksVisibleContent(data))warnings.push(emptyEmbeddedImage+entry.name);
   else if(reading.problem){incomplete=true;warnings.push('Imagem incorporada não pôde ser lida: '+entry.name);}
   else{mergeExtractedFields(fields,reading.fields);texts.push('IMAGEM INCORPORADA: '+entry.name+'\n'+reading.text);}
   if(texts.join('\n').length>maxText)throw Error('Word excede o limite de texto. Divida o arquivo.');
   progress?.({...native,version:readerVersion,fields,text:texts.join('\n\n'),digitalFields,needsReview:true,incomplete:true,method:'DOCX com OCR'});
  }
  return {...native,version:readerVersion,problem:texts.some(text=>text.trim())?'':native.problem,fields,text:texts.join('\n\n'),digitalFields,needsReview:usedOcr,incomplete,warnings,method:usedOcr?'DOCX com OCR':'DOCX'};
 }
 if(extension===".pdf") {
  if(bytes.subarray(0,5).toString()!=="%PDF-")throw Error("O conteúdo recebido não corresponde a um PDF válido.");
  return pdf(bytes,progress,false,false,name,options);
 }
 if(/\.(png|jpe?g|webp|tiff?|bmp|gif)$/i.test(extension))return image(bytes,name);
 if([".odt",".xlsx",".pptx"].includes(extension))return office(bytes,name,progress,identification);
 if(extension===".doc") {
  if(bytes.subarray(0,8).toString("hex")!=="d0cf11e0a1b11ae1")throw Error("Arquivo DOC antigo inválido. Não basta renomear a extensão.");
  const WordExtractor=require("word-extractor"),doc=await new WordExtractor().extract(bytes);
  const text=[doc.getBody(),doc.getHeaders(),doc.getFootnotes(),doc.getEndnotes()].filter(Boolean).join("\n");
  return {...result(identification?text.slice(0,10000):text,"Word DOC"),needsReview:!!text.trim()};
 }
 throw Error("Formato sem leitor disponível.");
}
/** Same thresholds as the OCR loops: smaller images are logos and icons, never read. */
async function readableImage(data:Buffer) {
 const meta=await sharp(await prepareImage(data),{limitInputPixels:24000000}).metadata();
 return !!meta.width&&!!meta.height&&meta.width*meta.height>=60000&&meta.height>=100&&meta.width>=150;
}
/** Reading without OCR, for a host without PaddleOCR: digital PDF text, Word, ODT, spreadsheets and slides.
 * Returns null when any page or embedded image needs OCR; that file waits for the full reader instead of
 * being read partially. Results equal those of readDocument for the same file. */
export async function readDigitalOnly(bytes:Buffer,name:string,region?:ReadingRegion,identification=false):Promise<Reading|null> {
 const extension=extname(name).toLowerCase();
 if(region){
  if(!region.identification||extension!=='.pdf'||!validReadingRegion(region))return null;
  const loading=await loadPdf(bytes);
  try{const document=await loading.promise;return region.page<=document.numPages?await identificationText(await document.getPage(region.page)):null;}
  finally{await loading.destroy();}
 }
 if(extension==='.pdf'){
  if(bytes.subarray(0,5).toString()!=="%PDF-")throw Error("O conteúdo recebido não corresponde a um PDF válido.");
  try{return await pdf(bytes,undefined,true);}
  catch(e:any){if(/ainda precisa de OCR/.test(e?.message||''))return null;throw e;}
 }
 if(!['.docx','.odt','.xlsx','.pptx','.doc'].includes(extension))return null;
 // Identification of ODT, XLSX and PPTX stops before embedded images; Word always reads them.
 if(extension!=='.doc'&&!(identification&&extension!=='.docx')){
  const media=extension==='.docx'?/^word\/media\/.+\.(png|jpe?g|webp|bmp|tiff?)$/i:/^(?:Pictures|ppt\/media|xl\/media)\/.+\.(png|jpe?g|webp|bmp|tiff?)$/i;
  for(const entry of Object.values(new PizZip(bytes).files))
   if(media.test(entry.name)&&await readableImage(entry.asNodeBuffer()))return null;
 }
 return readDocument(bytes,name,undefined,identification);
}
