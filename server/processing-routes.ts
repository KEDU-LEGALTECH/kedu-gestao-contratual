import {readingSnapshot} from "./reading-recovery-policy.js";
import {lockReading} from "./reading-write.js";
import {scopedOcrHealth} from './ocr-health.js';
import type { Express } from "express";
import multer from "multer";
import { acceptStored } from "./stored-upload.js";
import { z } from "zod";
import { all, one, run, db, id, now, audit, sql, auditAsync } from "./db.js";
import { access,permit,permissions,allocateAddendum,invalidate } from "./workflow.js";
import { ensureProcessing,processContract,processingSource,saveProcessingResult,buildProcessingPlan,processingFileProgress,resolutionSignature,divergenceField,divergenceSignature,queueCurrentReading } from "./contract-processing.js";
import {plausibleFieldValue} from "./field-plausibility.js";
import { editableKeys,extractProcessingFile,normalizeValue } from "./processing-extract.js";
import { sha256,officialValues } from "./official-templates.js";
import { fileBytes,largeFileUrl,saveProcessingFile,storedSize } from "./processing-files.js";
import { contentType } from "./object-path.js";
import { generate,review } from "./documents.js";
import { readProcessingFile,supportedReading } from "./file-reading.js";
import sharp from "sharp";
import { prepareImage } from "./image-input.js";
import {processingSummaryReport} from './processing-summary.js';
import {readingFilename} from './reading-format.js';
import {recordReadingGold} from './reading-gold.js';
import {readerAvailable} from './paddle-ocr.js';
// A hosted API without PaddleOCR would read with Tesseract alone, which loses fields: refuse instead.
// Digital files (PDF text, Word, spreadsheets) are still read there; region reading is always OCR.
const requireReader=()=>{if(!readerAvailable())throw Object.assign(Error('Leitura de região indisponível nesta hospedagem até o leitor PaddleOCR ser ativado. Os arquivos e os dados já lidos continuam disponíveis.'),{status:503});};
const upload=acceptStored(multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:1}}),20*1024*1024);
const snapshot=(values:Record<string,string>)=>JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a],[b])=>a.localeCompare(b))));
async function get(req:any,write=false) {
 permit(req.user,"files");permit(req.user,"bank");if(write)permit(req.user,"write");
 const {demand,ticket}=await processingSource(req.params.id);
 if(!demand || !ticket)throw Object.assign(Error("Esta demanda não possui chamado real do GLPI vinculado."),{status:404});
 access(req.user,demand);if(write && ["Concluído","Cancelado","Em assinatura"].includes(demand.stage))throw Error("Demanda encerrada ou em assinatura não permite alterações.");
 return {demand,ticket};
}
export async function processingView(did:string) {
 const job=await ensureProcessing(did);if(!job)return null;
 if(job.status!=="Analisando")return saveProcessingResult(did);
 return {status:"Analisando",revision:job.revision,ticket_hash:job.ticket_hash,issues:[],values:{},files:[],templates:[]};
}
export function registerProcessingRoutes(app:Express,process:(did:string,userId?:string|null,download?:any,force?:boolean)=>Promise<any>=processContract) {
 app.get('/api/processing/ocr-health',async(req:any,res)=>{
  permit(req.user,'files');permit(req.user,'bank');
  const ids=new Set<string>();
  for(const d of await sql.all('SELECT * FROM demands')){
   try{access(req.user,d);ids.add(d.id);}catch(error:any){if(error.status!==403)throw error;}
  }
  res.setHeader('Cache-Control','no-store');res.json(await scopedOcrHealth(sql,ids));
 });
 app.get('/api/processing/progress',async (req:any,res)=>{
  permit(req.user,'files');permit(req.user,'bank');
  const ids=new Set(z.string().max(100000).parse(req.query.ids).split(',').filter(Boolean));
  const demands=[];
  for(const d of await sql.all('SELECT * FROM demands')){
   if(!ids.has(d.id))continue;
   try{access(req.user,d);}catch(error:any){if(error.status===403)continue;throw error;}
   demands.push(await processingFileProgress(d.id));
  }
  const files=demands.flatMap(d=>d.files.map((f:any)=>({...f,demandId:d.demandId})));
  const counts={queued:0,running:0,completed:0,failed:0,waiting:0,skipped:0,unidentified:0};
  for(const file of files)counts[file.state as keyof typeof counts]++;
  res.setHeader('Cache-Control','no-store');res.json({counts,total:files.length,paused:demands.some(d=>d.paused),attachmentsUnavailable:demands.filter(d=>d.attachmentsUnavailable).length,files,updatedAt:now()});
 });
 app.get('/api/processing/summary',async (req:any,res)=>{
  permit(req.user,'files');permit(req.user,'bank');
  const stage=z.enum(['Aguardando análise','Conferência parcial','Aguardando correção']).parse(req.query.stage);
  const ids=z.string().max(100000).parse(req.query.ids).split(',');
  const selected=new Set(ids),rows=[];
  for(const d of await sql.all('SELECT d.*,s.name AS school FROM demands d LEFT JOIN schools s ON s.id=d.school_id ORDER BY d.glpi_id DESC,d.id')){
   if(!selected.has(d.id))continue;
   try{access(req.user,d);}catch(error:any){if(error.status===403)continue;throw error;}
   const plan=d.glpi_id?await processingView(d.id):null;
   const status=plan?.status||d.stage;
   if(status===stage)rows.push({...d,status,school:d.school||'Organização não informada',issues:plan?.issues||[],comparisons:plan&&'comparisons' in plan?plan.comparisons:[]});
  }
  res.setHeader('Cache-Control','no-store');res.json(processingSummaryReport(stage,rows));
 });
 app.post('/api/demands/:id/processing/files/:file/region',async(req:any,res)=>{
  const {demand:d}=await get(req,true);requireReader();
  const body=z.object({revision:z.number().int(),region:z.object({page:z.number().int().min(1).max(200),x:z.number().min(0).max(1),y:z.number().min(0).max(1),width:z.number().min(.02).max(1),height:z.number().min(.02).max(1),rotation:z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)])})}).parse(req.body);
  const current=await processingView(d.id),file=await sql.one('SELECT * FROM processing_files WHERE id=? AND demand_id=?', req.params.file, d.id);
  if(!storedSize(file)||!current?.files?.some((f:any)=>f.id===file.id))throw Object.assign(Error('Arquivo não disponível nesta versão.'),{status:404});
  if(current.revision!==body.revision||current.status==='Analisando')throw Object.assign(Error('A demanda mudou. Atualize a página.'),{status:409});
  const hash=current.ticket_hash,reading=await readProcessingFile(await fileBytes(file),file.name,body.region);
  const latest=await processingView(d.id);
  if(latest?.revision!==body.revision||latest?.ticket_hash!==hash)throw Object.assign(Error('A demanda mudou durante a leitura. Tente novamente.'),{status:409});
  res.json(reading);
 });
 app.get("/api/demands/:id/processing",async (req:any,res)=>{await get(req);res.json(await processingView(req.params.id));});
 app.post("/api/demands/:id/processing/recheck",async(req:any,res)=>{await get(req,true);await process(req.params.id,req.user.id,undefined,true);res.json(await processingView(req.params.id));});
 app.post('/api/demands/:id/processing/files/:file/fields/:field/confirm',async (req:any,res)=>{
  const {demand:d}=await get(req,true),body=z.object({revision:z.number().int().min(1),value:z.string().min(1).max(500),confirmed:z.literal(true)}).parse(req.body);
  await sql.transaction(async()=>{
   if(req.params.file)await lockReading(sql,req.params.file);
   const plan=await buildProcessingPlan(d.id);
   if(!plan||plan.job.status==='Analisando'||plan.job.revision!==body.revision||plan.job.ticket_hash!==plan.ticket.hash)throw Object.assign(Error('A leitura mudou. Reabra a demanda.'),{status:409});
   const current=plan.files.find(f=>f.id===req.params.file),field=current?.fieldReviews.find(f=>f.key===req.params.field);
   if(!current||current.incomplete||current.problem||!current.available||!field||field.values.length!==1||field.values[0]!==body.value||field.confirmed)throw Object.assign(Error('Campo indisponível, ambíguo ou já conferido. Corrija a leitura antes de confirmar.'),{status:409});
   const file=await sql.one('SELECT extracted FROM processing_files WHERE id=? AND demand_id=?', current.id, d.id);
   await sql.run('INSERT INTO processing_field_reviews VALUES(?,?,?,?,?,?) ON CONFLICT(file_id,field) DO UPDATE SET extraction_hash=excluded.extraction_hash,value=excluded.value,author=excluded.author,created=excluded.created', current.id, field.key, sha256(Buffer.from(file.extracted)), body.value, req.user.id, now());
   await recordReadingGold(current.id,field.key,body.value,sha256(Buffer.from(file.extracted)),req.user.id,field.excerpt||'Conferido pelo usuário no original.');
   await sql.run('UPDATE contract_processing SET revision=revision+1 WHERE demand_id=?', d.id);await invalidate(d.id);
   await auditAsync(d.id, req.user.id, 'Campo conferido com o original: '+field.label+' — '+current.name+'. Não constitui aprovação jurídica.');
   await saveProcessingResult(d.id);
  });
  res.json(await processingView(d.id));
 });
 app.post('/api/demands/:id/processing/files/:file/fields/:field/correct-reading',async (req:any,res)=>{
  const {demand:d}=await get(req,true);
  const body=z.object({revision:z.number().int().min(1),value:z.string().trim().min(1).max(500),evidence:z.string().trim().min(5).max(2000),confirmed:z.literal(true)}).parse(req.body);
  if(!editableKeys.includes(req.params.field))throw Error('Campo de leitura não permitido.');
  const compact=(s:string)=>s.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
  const value=normalizeValue(req.params.field,body.value);
  if(!value||!compact(value)||!compact(body.evidence).includes(compact(value)))throw Error('Transcreva o trecho do original que contém o valor informado.');
  await sql.transaction(async()=>{
   if(req.params.file)await lockReading(sql,req.params.file);
   const plan=await buildProcessingPlan(d.id),file=await sql.one('SELECT * FROM processing_files WHERE id=? AND demand_id=?', req.params.file, d.id);
   if(!plan||plan.job.status==='Analisando'||plan.job.revision!==body.revision||!plan.files.some(f=>f.id===file?.id)||!storedSize(file))throw Object.assign(Error('O documento mudou ou está indisponível. Atualize a página.'),{status:409});
   const reading=readingSnapshot(file.extracted);
   if(reading.incomplete||file.problem)throw Error('Conclua a leitura do arquivo antes de corrigir um campo.');
   reading.fields[req.params.field]=[value];
   const extracted=JSON.stringify(reading),hash=sha256(Buffer.from(extracted));
   await sql.run('UPDATE processing_files SET extracted=? WHERE id=?', extracted, file.id);
   await sql.run('UPDATE processing_field_reviews SET extraction_hash=? WHERE file_id=? AND extraction_hash=?', hash,file.id,sha256(Buffer.from(file.extracted)));
   await sql.run('INSERT INTO processing_field_reviews VALUES(?,?,?,?,?,?) ON CONFLICT(file_id,field) DO UPDATE SET extraction_hash=excluded.extraction_hash,value=excluded.value,author=excluded.author,created=excluded.created', file.id, req.params.field, hash, value, req.user.id, now());
   await recordReadingGold(file.id,req.params.field,value,hash,req.user.id,body.evidence);
   await sql.run('UPDATE contract_processing SET revision=revision+1 WHERE demand_id=?', d.id);await invalidate(d.id);
   await auditAsync(d.id, req.user.id, 'Transcrição de campo corrigida e conferida no original; gabarito registrado. Arquivo original preservado.');
   await saveProcessingResult(d.id);
  });
  res.json(await processingView(d.id));
 });
 // Human decisions the reader cannot make: which reference applies and why a finding is acceptable.
 app.post('/api/demands/:id/processing/resolutions',async (req:any,res)=>{
  const body=z.object({revision:z.number().int().min(1),kind:z.enum(['reference','validation','divergence']),field:z.string().min(1).max(40),value:z.string().trim().max(500).optional(),note:z.string().trim().min(5).max(1000),confirmed:z.literal(true)}).parse(req.body);
  // Any profile that edits or reviews demands may accept a divergence, always with a justification.
  const {demand:d}=await get(req,body.kind!=='divergence');
  if(body.kind==='divergence'){
   if(!['write','legal'].some(action=>permissions[req.user.role]?.includes(action)))throw Object.assign(Error('Seu perfil não tem permissão para esta ação.'),{status:403});
   if(['Concluído','Cancelado','Em assinatura'].includes(d.stage))throw Error('Demanda encerrada ou em assinatura não permite alterações.');
  }
  await sql.transaction(async()=>{
   const plan=await buildProcessingPlan(d.id);
   if(!plan||plan.job.status==='Analisando'||plan.job.revision!==body.revision||plan.job.ticket_hash!==plan.ticket.hash)throw Object.assign(Error('A análise mudou. Reabra a demanda.'),{status:409});
   let signature:string,value='',label:string;
   if(body.kind==='reference'){
    const row=plan.comparisons.find((c:any)=>c.field===body.field&&c.status==='ambiguous');
    if(!row)throw Object.assign(Error('Esta referência não está pendente.'),{status:409});
    value=normalizeValue(body.field,body.value||'');
    if(!value)throw Error('Informe o valor correto da referência.');
    if(['cnpj','representanteCpf','documentoTitular'].includes(body.field)&&!plausibleFieldValue(body.field,value))throw Error('O documento informado tem dígitos verificadores inválidos.');
    signature=resolutionSignature(body.field,row.expected);label='Referência do chamado definida: '+row.label;
   }else if(body.kind==='divergence'){
    const row=plan.comparisons.find((c:any)=>c.field===body.field&&c.status==='different');
    if(!row)throw Object.assign(Error('Esta divergência não está pendente.'),{status:409});
    // Tied to both values: if the document or the GLPI request changes, the acceptance no longer applies.
    signature=divergenceSignature(body.field,row.found,row.expected);
    label=`Divergência aceita: ${row.label} (documento: ${row.found}; GLPI: ${row.expected})`;
   }else{
    const finding=plan.validationFindings.find((f:any)=>f.field===body.field&&!f.resolution);
    if(!finding)throw Object.assign(Error('Este achado não está pendente.'),{status:409});
    signature=resolutionSignature(body.field,finding.found);label='Achado de validação conferido: '+body.field;
   }
   // Accepted divergences share the validation kind (no schema change), under a "divergence:" field.
   const [kind,field]=body.kind==='divergence'?['validation',divergenceField(body.field)]:[body.kind,body.field];
   await sql.run('INSERT INTO processing_resolutions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(demand_id,kind,field) DO UPDATE SET signature=excluded.signature,value=excluded.value,note=excluded.note,author=excluded.author,created=excluded.created', d.id, kind, field, signature, value, body.note, req.user.id, now());
   await sql.run('UPDATE contract_processing SET revision=revision+1 WHERE demand_id=?', d.id);await invalidate(d.id);
   await auditAsync(d.id, req.user.id, label+'. Justificativa: '+body.note+'. Não constitui aprovação jurídica.');
   await saveProcessingResult(d.id);
  });
  res.json(await processingView(d.id));
 });
 app.post("/api/demands/:id/processing/files/:file/confirm",async (req:any,res)=>{
  const {demand:d}=await get(req,true),b=z.object({revision:z.number().int().min(1),confirmed:z.literal(true)}).parse(req.body);
  await sql.transaction(async () => {
   if(req.params.file)await lockReading(sql,req.params.file);
   const plan=await buildProcessingPlan(d.id);
   if(!plan || plan.job.status==="Analisando" || plan.job.revision!==b.revision || plan.job.ticket_hash!==plan.ticket.hash)throw Object.assign(Error("A leitura mudou. Reabra o documento antes de confirmar."),{status:409});
   const current=plan.files.find(f=>f.id===req.params.file),file=current && await sql.one("SELECT * FROM processing_files WHERE id=? AND demand_id=?", current.id, d.id);
   if(file && readingSnapshot(file.extracted).incomplete)throw Error('A leitura está incompleta e não pode ser confirmada. Aguarde a recuperação automática das páginas pendentes; o original permanece disponível.');
   if(!file || file.problem || !current.needsReview || !current.text)throw Object.assign(Error("Este arquivo não está disponível para confirmação de leitura."),{status:409});
   await sql.run("INSERT INTO processing_file_reviews VALUES(?,?,?,?) ON CONFLICT(file_id) DO UPDATE SET extraction_hash=excluded.extraction_hash,author=excluded.author,created=excluded.created", file.id, sha256(Buffer.from(file.extracted)), req.user.id, now());
   for(const field of current.fieldReviews)if(field.values.length===1)await recordReadingGold(file.id,field.key,field.values[0],sha256(Buffer.from(file.extracted)),req.user.id,field.excerpt||'Leitura completa conferida pelo usuário no original.');
   await sql.run("UPDATE contract_processing SET revision=revision+1 WHERE demand_id=?", d.id);await invalidate(d.id);
   await auditAsync(d.id, req.user.id, "Texto extraído conferido com o original: "+file.name+". Não constitui aprovação jurídica.");
   await saveProcessingResult(d.id);
  });
  res.json(await processingView(d.id));
 });
 app.post("/api/demands/:id/processing/preview",async (req:any,res)=>{
  const {demand:d}=await get(req,true),plan=await buildProcessingPlan(d.id);
  if(!plan?.version)throw Error("Selecione o modelo correspondente antes de gerar a prévia.");
  const preview=await officialValues({...d,type:plan.type,data:JSON.stringify(plan.values)},plan.values,plan.version,"preview");
  const bytes=generate(Buffer.from(plan.version.bytes),preview.values),previewId=id();
  await sql.run("INSERT INTO template_previews VALUES(?,?,?,?,?,?,?,?)", previewId, d.id, plan.version.id, d.data_version, JSON.stringify(preview.values), bytes, req.user.id, now());
  await auditAsync(d.id, req.user.id, "Prévia do modelo para homologação; não é contrato liberado para assinatura.");
  res.json({id:previewId,url:`/api/previews/${previewId}/download`});
 });
 app.post("/api/demands/:id/processing/correct",async (req:any,_res,next)=>{await get(req,true);next();},upload.single("file"),async(req:any,res)=>{
  const {demand:d,ticket}=await get(req,true),job=await ensureProcessing(d.id);
  const b=z.object({revision:z.coerce.number().int().min(1),values:z.string(),template_id:z.string().optional(),document_id:z.string().optional()}).parse(req.body);
  if(job.status==="Analisando" || job.revision!==b.revision || job.ticket_hash!==ticket.hash)throw Object.assign(Error("A análise mudou. Reabra a demanda antes de corrigir."),{status:409});
  const values=z.record(z.string(),z.string().trim().max(500)).parse(JSON.parse(b.values));
  if(Object.keys(values).some(k=>!editableKeys.includes(k)))throw Error("Campo de correção não autorizado.");
  let file:any=null;
  if(req.file){
   if(!supportedReading.test(readingFilename(req.file.buffer,req.file.originalname)))throw Error("Envie PDF, imagem, Word, ODT, XLSX, PPTX, TXT ou CSV de até 20 MB.");
   if(!JSON.parse(ticket.payload).documents.some((x:any)=>String(x.id)===b.document_id))throw Error("Selecione qual anexo está sendo corrigido.");
   const extracted=await readProcessingFile(req.file.buffer,req.file.originalname);
   if(extracted.problem&&!extracted.awaitingOcr&&!extracted.incomplete&&!extracted.transient)throw Error(extracted.problem);
   file={name:req.file.originalname.replace(/[\r\n\\/]/g,"_").slice(0,180),extracted};
  }
  await get(req,true);
  await sql.transaction(async () => {
   const latest=await ensureProcessing(d.id);
   if(latest.revision!==b.revision || latest.ticket_hash!==ticket.hash || latest.status==="Analisando")throw Object.assign(Error("A análise mudou durante a leitura. Reabra a demanda."),{status:409});
   if(file)await saveProcessingFile({id:id(),demand_id:d.id,document_id:b.document_id!,ticket_hash:ticket.hash+":correction:"+id(),name:file.name,mime:req.file.mimetype||"application/octet-stream",bytes:req.file.buffer,extracted:JSON.stringify(file.extracted),problem:file.extracted.problem||"",created:now()});
   const changed=await sql.run("UPDATE contract_processing SET overrides=?,template_id=?,revision=revision+1,updated=? WHERE demand_id=? AND revision=?", JSON.stringify({...JSON.parse(job.overrides),...values}), b.template_id||job.template_id, now(), d.id, b.revision);
   if(!changed.changes)throw Error("Conflito de edição. Reabra a demanda.");
   await invalidate(d.id);
   await auditAsync(d.id, req.user.id, "Correção manual do preenchimento: "+Object.keys(values).join(", ")+(file?"; nova cópia do documento preservada":"")+". Não constitui aprovação jurídica.");
   await saveProcessingResult(d.id);
  });
  if(file)await queueCurrentReading(d.id,true);
  res.json(await processingView(d.id));
 });
 app.post("/api/demands/:id/processing/export",async (req:any,res)=>{
  const {demand:d}=await get(req,true);
  const b=z.object({revision:z.number().int().min(1)}).parse(req.body);
  let outputId="";
  await sql.transaction(async () => {
   const plan=await buildProcessingPlan(d.id);
   if(!plan || plan.job.revision!==b.revision || plan.job.ticket_hash!==plan.ticket.hash || plan.job.status==="Analisando")throw Object.assign(Error("Análise desatualizada. Reabra a demanda."),{status:409});
   if(plan.issues.length || !plan.generated || !plan.version)throw Object.assign(Error("O contrato ainda possui pendências. Corrija antes de baixar."),{status:409});
   const hash=sha256(Buffer.from(plan.version.bytes));
   let contractId=d.contract_id;
   if(plan.type==="Aditivo") {
    const own=await sql.one("SELECT * FROM contracts WHERE id=?", contractId);
    if(own?.parent_id!==plan.matrix.id) {
     const allocated=await allocateAddendum(d.school_id,plan.matrix.id,false);contractId=allocated.id;
     if(allocated.sequence!==plan.sequence)throw Error("A numeração mudou. Reabra a demanda para conferir.");
    }
   } else if(!contractId){contractId=id();await sql.run("INSERT INTO contracts(id,school_id) VALUES(?,?)", contractId, d.school_id);}
   const previous=await sql.one("SELECT * FROM processing_exports WHERE demand_id=? AND revision=? AND ticket_hash=? AND template_id=? AND template_hash=? ORDER BY rowid DESC LIMIT 1", d.id, plan.job.revision, plan.ticket.hash, plan.version.id, hash);
   if(previous && previous.snapshot===snapshot(plan.derived))outputId=previous.id;
   else {
    outputId=id();
    await sql.run("INSERT INTO processing_exports VALUES(?,?,?,?,?,?,?,?,?,?)", outputId, d.id, plan.job.revision, plan.ticket.hash, plan.version.id, hash, snapshot(plan.derived), plan.generated, req.user.id, now());
    await sql.run("UPDATE demands SET contract_id=?,type=?,data=?,data_version=data_version+1,confirmed=0 WHERE id=?", contractId, plan.type, JSON.stringify({...JSON.parse(d.data),...plan.values}), d.id);
    await invalidate(d.id);
    await auditAsync(d.id, req.user.id, "Contrato gerado no modelo "+plan.template.name+" após validação de preenchimento; revisão jurídica/assinatura não automáticas.");
   }
  });
  res.json({id:outputId,url:`/api/demands/${d.id}/processing/exports/${outputId}`});
 });
 app.get("/api/demands/:id/processing/exports/:export",async (req:any,res)=>{
  const {demand:d}=await get(req),file=await sql.one("SELECT * FROM processing_exports WHERE id=? AND demand_id=?", req.params.export, d.id),plan=await buildProcessingPlan(d.id);
  if(!file || !plan || plan.issues.length || plan.job.status==="Analisando" || plan.job.revision!==file.revision || plan.ticket.hash!==file.ticket_hash || !plan.version || plan.version.id!==file.template_id || sha256(Buffer.from(plan.version.bytes))!==file.template_hash || snapshot(plan.derived)!==file.snapshot)throw Object.assign(Error("O documento está desatualizado ou possui pendências. Reabra a demanda para validar."),{status:409});
  await auditAsync(d.id, req.user.id, "Download do contrato com preenchimento validado: "+file.id);
  res.setHeader("Cache-Control","no-store");res.type("application/vnd.openxmlformats-officedocument.wordprocessingml.document").attachment("Contrato-"+d.id+".docx").send(Buffer.from(file.bytes));
 });
 app.get("/api/demands/:id/processing/files/:file",async (req:any,res)=>{
  const {demand:d}=await get(req),file=await sql.one("SELECT * FROM processing_files WHERE id=? AND demand_id=?", req.params.file, d.id);
  if(!file || !storedSize(file))throw Error("Arquivo não disponível.");
  const link=await largeFileUrl(file,file.name);
  if(link){res.setHeader("Cache-Control","no-store");return res.redirect(302,link);}
  const bytes=await fileBytes(file);
  res.setHeader("Cache-Control","no-store");res.type(file.mime).attachment(file.name).send(bytes);
 });
 app.get("/api/demands/:id/processing/files/:file/view",async(req:any,res)=>{
  const {demand:d}=await get(req),file=await sql.one("SELECT * FROM processing_files WHERE id=? AND demand_id=?", req.params.file, d.id);
  if(!file || !storedSize(file))throw Object.assign(Error("Arquivo não disponível."),{status:404});
  // A large PDF or image opens straight from Storage, which serves it with its own type.
  if(file.bytes_head&&contentType(file.bytes_head)!=="application/octet-stream"){
   const link=await largeFileUrl(file);
   if(link){res.setHeader("Cache-Control","no-store");return res.redirect(302,link);}
  }
  const bytes=await fileBytes(file);
  const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?"image/png":bytes[0]===255 && bytes[1]===216 && bytes[2]===255?"image/jpeg":bytes.subarray(0,5).toString()==="%PDF-"?"application/pdf":null;
  if(!mime){
   if(!/\.(webp|gif|tiff?|bmp)$/i.test(file.name))throw Object.assign(Error("Use a visualização de texto ou baixe o original deste documento."),{status:415});
   const preview=await sharp(await prepareImage(bytes),{limitInputPixels:24000000,page:0,pages:1}).resize({width:3200,height:3200,fit:"inside",withoutEnlargement:true}).png().toBuffer();
   res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Content-Disposition","inline");res.type("image/png").send(preview);return;
  }
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Content-Disposition","inline");res.type(mime).send(bytes);
 });
}
