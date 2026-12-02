import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";

function inspect(overrides:NodeJS.ProcessEnv){
 return spawnSync(process.execPath,["--import","tsx","server/readiness.ts"],{encoding:"utf8",env:{...process.env,DOTENV_CONFIG_PATH:join(tmpdir(),"kedu-readiness-no-env"),...overrides}});
}
test("verificação de produção PostgreSQL não recorre ao SQLite nem expõe a conexão inválida",()=>{
 const missing=join(mkdtempSync(join(tmpdir(),"kedu-readiness-")),"não-existe.sqlite");
 const secret="credencial-ficticia-que-nao-deve-aparecer";
 const result=inspect({KEDU_DATABASE:"postgres",KEDU_PG_SCHEMA:"kedu_migration",DATABASE_PATH:missing,SUPABASE_URL:"https://projeto.supabase.co",SUPABASE_DATABASE_URL:`postgresql://teste:${secret}@outro-host.invalid:5432/postgres`});
 assert.equal(result.status,2,result.stderr);
 const report=JSON.parse(result.stdout);
 assert.equal(report.database,"postgres");assert.equal(report.schema,"kedu_migration");assert.equal(report.readOnly,true);assert.equal(report.readyForTeam,false);
 assert.match(report.issues.join(" "),/Supabase/);
 assert.ok(!result.stdout.includes(secret));assert.ok(!result.stderr.includes(secret));
});
test("esquema inválido é recusado antes de qualquer conexão",()=>{
 const result=inspect({KEDU_DATABASE:"postgres",KEDU_PG_SCHEMA:'kedu_migration; DROP TABLE users'});
 assert.equal(result.status,2);
 const report=JSON.parse(result.stdout);
 assert.equal(report.readyForTeam,false);
 assert.match(report.issues.join(" "),/modo somente leitura/);
});

test("diagnóstico SQLite verifica o hash homologado sem alterar o banco",()=>{
 const path=join(mkdtempSync(join(tmpdir(),"kedu-readiness-local-")),"test.sqlite");
 const db=new DatabaseSync(path),bytes=Buffer.from("modelo fictício"),hash=createHash('sha256').update(bytes).digest('hex');
 db.exec(`CREATE TABLE users(id TEXT,email TEXT);
 CREATE TABLE template_versions(id TEXT,status TEXT,bytes BLOB);
 CREATE TABLE template_sources(version_id TEXT,template_hash TEXT);
 CREATE TABLE template_homologations(version_id TEXT,template_hash TEXT,reference TEXT,user_id TEXT,created TEXT);
 CREATE TABLE inactive_template_versions(version_id TEXT);`);
 db.prepare("INSERT INTO users VALUES('u','teste@example.invalid')").run();
 db.prepare("INSERT INTO template_versions VALUES('v','aprovado',?)").run(bytes);
 db.prepare("INSERT INTO template_sources VALUES('v',?)").run(hash);
 db.prepare("INSERT INTO template_homologations VALUES('v',?,'Aprovação fictícia','u','2026-12-02')").run(hash);
 db.close();
 const env={KEDU_DATABASE:"sqlite",DATABASE_PATH:path,DEMO_SEED:"false",ALLOWED_ORIGINS:"https://portal.example.invalid",BACKUP_INTERVAL_HOURS:"6",BACKUP_COPY_DIR:"backups-ficticios",BACKUP_KEEP:"28"};
 const before=readFileSync(path);
 const result=inspect(env),report=JSON.parse(result.stdout);
 assert.equal(report.database,"sqlite");assert.equal(report.readOnly,true);
 assert.ok(!report.issues.some((s:string)=>/hash|homologação/.test(s)));
 assert.match(report.warnings.join(' '),/não mede a produção/);
 assert.deepEqual(readFileSync(path),before);
 const changed=new DatabaseSync(path);changed.prepare("UPDATE template_versions SET bytes=?").run(Buffer.from('versão diferente'));changed.close();
 const divergent=JSON.parse(inspect(env).stdout);
 assert.equal(divergent.readyForTeam,false);
 assert.match(divergent.issues.join(' '),/homologação.*hash/);
});
