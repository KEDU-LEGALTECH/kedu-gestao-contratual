import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,existsSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// The function builder compiles through a config outside the project, unlike npm run build.
// Compile only: no server is started and no environment file or database is loaded.
test('função Vercel compila com tsconfig temporário fora do projeto e mantém os tipos do Node',()=>{
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 const folder=mkdtempSync(join(tmpdir(),'kedu-vercel-types-'));
 const require=createRequire(import.meta.url);
 const compiler=join(dirname(require.resolve('typescript/package.json')),'bin','tsc');
 try{
  const config=join(folder,'tsconfig.json');
  writeFileSync(config,JSON.stringify({extends:join(root,'tsconfig.json'),compilerOptions:{
   sourceMap:true,inlineSourceMap:false,inlineSources:true,declaration:false,declarationMap:false,
   emitDeclarationOnly:false,noEmit:false,outDir:join(folder,'output'),rootDir:root,
   incremental:false,composite:false,noCheck:true,rewriteRelativeImportExtensions:true,
  },files:[join(root,'api/index.ts')],include:[],exclude:[]}));
  const result=spawnSync(process.execPath,[compiler,'--project',config],{cwd:root,encoding:'utf8',timeout:60000});
  const diagnostics=(result.stdout||'')+(result.stderr||'');
  assert.ifError(result.error);
  assert.equal(result.status,0,diagnostics);
  assert.doesNotMatch(diagnostics,/TS2688/);
  assert.ok(existsSync(join(folder,'output/api/index.js')),'a compilação deve emitir a entrada da função');
  assert.ok(existsSync(join(folder,'output/server/index.js')),'a compilação deve incluir o servidor');
 }finally{
  const target=realpathSync(folder),base=realpathSync(tmpdir());
  assert.ok(target.startsWith(base+sep+'kedu-vercel-types-'),'limpeza restrita à pasta temporária criada pelo teste');
  rmSync(target,{recursive:true,force:true});
 }
});
