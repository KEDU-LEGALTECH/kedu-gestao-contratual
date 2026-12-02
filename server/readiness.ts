import "dotenv/config";
import {DatabaseSync} from "node:sqlite";
import {existsSync} from "node:fs";
import {createHash} from "node:crypto";
import postgres from "postgres";
import {backupInterval,backupCopyConfig,backupKeep} from "./backup-service.js";
import {supabaseConfig} from "./supabase-config.js";

// This diagnostic never imports db.ts/openPostgres: those modules apply migrations.
const postgresMode=process.env.KEDU_DATABASE==="postgres";
const schema=process.env.KEDU_PG_SCHEMA||"kedu_migration";
const issues:string[]=[],warnings:string[]=[];
let db:DatabaseSync|undefined,pool:ReturnType<typeof postgres>|undefined;
const checkModels=(rows:any[])=>{
 if(!rows.length)warnings.push("Nenhum modelo oficial cadastrado; geração e integridade jurídica dependem de modelo aplicável homologado.");
 const pending=rows.filter(r=>!r.approved_hash||!r.reference||!r.reviewer||!r.approved_at||r.status!=="aprovado"||!r.bytes||r.template_hash!==r.approved_hash||createHash('sha256').update(Buffer.from(r.bytes)).digest('hex')!==r.approved_hash).length;
 if(pending)issues.push(`${pending} versões oficiais ainda dependem de homologação jurídica ou têm divergência de hash.`);
};
const modelQuery=`SELECT v.status,v.bytes,s.template_hash,h.template_hash AS approved_hash,h.reference,h.user_id AS reviewer,h.created AS approved_at
 FROM template_sources s JOIN template_versions v ON v.id=s.version_id
 LEFT JOIN template_homologations h ON h.version_id=v.id
 LEFT JOIN inactive_template_versions i ON i.version_id=v.id WHERE i.version_id IS NULL`;
try{
 if(postgresMode){
  if(!/^[a-z_][a-z0-9_]{0,62}$/.test(schema))throw Error("Invalid schema");
  const config=supabaseConfig();
  pool=postgres(config.connection,{ssl:config.ssl,max:1,connect_timeout:10,idle_timeout:5,prepare:false,onnotice:()=>{}});
  await pool.begin(async tx=>{
   await tx.unsafe("SET TRANSACTION READ ONLY");
   await tx.unsafe(`SET LOCAL search_path TO "${schema}", pg_catalog`);
   await tx.unsafe("SET LOCAL statement_timeout = '5000ms'");
   await tx.unsafe("SELECT 1");
   checkModels(await tx.unsafe(modelQuery));
   const [accounts]=await tx.unsafe("SELECT COUNT(*) AS n FROM users WHERE email NOT LIKE '%@demo.kedu.local'");
   if(!Number(accounts.n))issues.push("Criar contas reais individuais antes da publicação.");
   const [demo]=await tx.unsafe("SELECT COUNT(*) AS n FROM users WHERE email LIKE '%@demo.kedu.local'");
   if(Number(demo.n))issues.push("Existem contas demonstrativas no banco selecionado para produção.");
  });
  warnings.push("Backup PostgreSQL e arquivos do Storage: confirmar a execução e a restauração pelos respectivos serviços; este diagnóstico não as certifica.");
 }else{
  db=new DatabaseSync(process.env.DATABASE_PATH||"data/kedu.sqlite",{readOnly:true});
  if((db.prepare("PRAGMA integrity_check").get() as any).integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").all().length)issues.push("Integridade do banco local precisa ser corrigida.");
  checkModels(db.prepare(modelQuery).all());
  const accounts=(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email NOT LIKE '%@demo.kedu.local'").get() as any).n;
  if(!accounts)issues.push("Criar contas reais individuais antes da publicação.");
  warnings.push("Este diagnóstico consultou apenas SQLite local; ele não mede a produção no Supabase.");
  if(!backupInterval())issues.push("Habilitar backups automáticos (BACKUP_INTERVAL_HOURS).");
  if(!backupCopyConfig().dir)issues.push("Configurar a cópia externa diária dos backups (BACKUP_COPY_DIR).");
  if(!backupKeep())issues.push("Definir quantos backups manter no servidor (BACKUP_KEEP).");
 }
 if(process.env.DEMO_SEED!=="false")issues.push("Definir DEMO_SEED=false na implantação.");
 if(!existsSync("dist/index.html"))issues.push("Executar npm run build.");
 const origins=(process.env.ALLOWED_ORIGINS||"").split(",").map(s=>s.trim()).filter(Boolean);
 const validOrigin=(value:string)=>{try{const url=new URL(value);return url.protocol==="https:"&&!url.username&&!url.password&&url.origin===value;}catch{return false;}};
 if(!origins.length||origins.some(value=>!validOrigin(value)))issues.push("Configurar domínio HTTPS e ALLOWED_ORIGINS exato.");
}catch{
 // Connection strings, credentials and driver errors must never enter the report.
 issues.push(postgresMode?"Não foi possível verificar o Supabase em modo somente leitura. Confira conexão, certificado, permissões e esquema configurados.":"Não foi possível verificar o banco SQLite ou sua configuração. Confira o arquivo e os parâmetros locais.");
}finally{
 db?.close();
 if(pool)await pool.end({timeout:2}).catch(()=>{});
}
console.log(JSON.stringify({database:postgresMode?"postgres":"sqlite",...(postgresMode?{schema}:{}),readOnly:true,readyForTeam:issues.length===0,issues,warnings},null,2));
if(issues.length)process.exitCode=2;
