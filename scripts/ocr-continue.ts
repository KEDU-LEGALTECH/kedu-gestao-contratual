import {pathToFileURL} from 'node:url';
const repository='KEDU-LEGALTECH/kedu-gestao-contratual';
const workflow='paddleocr-check.yml';
/** Continue only a productive, bounded run on the existing free public runner.
 * No document, database credential, cache or artifact is sent to this API. */
export async function continueOcr(env:NodeJS.ProcessEnv,request:typeof fetch=fetch,now=Date.now()){
 const left=Number(env.OCR_BATCHES_LEFT),pending=Number(env.OCR_PENDING_AFTER);
 const before=Number(env.OCR_PROGRESS_BEFORE),after=Number(env.OCR_PROGRESS_AFTER);
 if(env.GITHUB_REPOSITORY!==repository||env.GITHUB_REF!=='refs/heads/migracao-supabase')return 'wrong_ref';
 if(!/^\d+$/.test(env.OCR_BATCHES_LEFT||'')||!Number.isInteger(left)||left<1||left>3)return 'batch_limit';
 if(!Number.isFinite(pending)||pending<=0||env.OCR_PAUSED!=='false')return 'idle_or_paused';
 if(!Number.isFinite(before)||!Number.isFinite(after)||after<=before)return 'no_progress';
 // A delayed scheduled run may finish at night. Its bounded continuation must not be discarded.
 if(!env.GH_TOKEN)return 'missing_token';
 const headers={Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
 const root='https://api.github.com/repos/'+repository;
 const get=async(path:string)=>{const r=await request(root+path,{headers,signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('github_http_'+r.status);return r.json();};
 try{
  // Fail closed if visibility ever changes: private runner usage may be billable.
  const repo=await get('');
  if(repo.private!==false||repo.full_name!==repository)return 'not_public';
  const runs=await get('/actions/workflows/'+workflow+'/runs?branch=migracao-supabase&per_page=20');
  if(!Array.isArray(runs.workflow_runs))return 'invalid_response';
  if(runs.workflow_runs.some((r:any)=>String(r.id)!==env.GITHUB_RUN_ID&&['queued','in_progress','waiting','pending','requested'].includes(r.status)))return 'already_scheduled';
  const r=await request(root+'/actions/workflows/'+workflow+'/dispatches',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({ref:'migracao-supabase',inputs:{run_worker:true,remaining_batches:String(left-1)}}),signal:AbortSignal.timeout(15000)});
  return r.status===204?'continued':'github_http_'+r.status;
 }catch{return 'github_unavailable';}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 console.log('Continuação de OCR: '+await continueOcr(process.env));
}
