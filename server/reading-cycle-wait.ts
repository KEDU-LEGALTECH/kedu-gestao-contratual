/** Wait inside the existing worker budget, without new runs or holding a database transaction. */
export async function waitForDeferredRetry(due:number|null,deadline:number,options:{
 now:()=>number; paused:()=>Promise<boolean>; heartbeat:()=>Promise<void>; sleep:(ms:number)=>Promise<void>
}){
 if(due===null||!Number.isFinite(due)||due<=options.now()||due>=deadline-2000)return false;
 while(options.now()<due){
  if(options.now()>=deadline-2000||await options.paused())return false;
  await options.sleep(Math.min(30000,due-options.now(),deadline-options.now()-2000));
  await options.heartbeat();
 }
 return !await options.paused()&&options.now()<deadline-2000;
}
