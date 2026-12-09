import {useEffect,useState} from 'react';
export function OcrHealthNotice({api,allowed}:{api:(path:string)=>Promise<any>;allowed:boolean}){
 const [health,setHealth]=useState<any>(null),[error,setError]=useState(false);
 useEffect(()=>{
  let active=true,inFlight=false;setHealth(null);setError(false);
  if(!allowed)return()=>{active=false;};
  async function refresh(){
   if(inFlight||document.visibilityState==='hidden')return;inFlight=true;
   try{const h=await api('/processing/ocr-health');if(active){setHealth(h);setError(false);}}
   catch{if(active)setError(true);}finally{inFlight=false;}
  }
  void refresh();const timer=setInterval(()=>void refresh(),60000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
 },[allowed]);
 return allowed?<OcrHealthStatus health={health} error={error}/>:null;
}
export function OcrHealthStatus({health,error=false}:{health:any;error?:boolean}){
 if(error)return <p className="inline-warning" role="status">Não foi possível atualizar o monitor de OCR. O avanço da fila ainda não pôde ser confirmado.</p>;
 if(!health?.pending)return null;
 const warning=['stalled','paused'].includes(health.state);
 return <section className={warning?'inline-warning':'panel'} role={health.state==='stalled'?'alert':'status'} aria-label="Monitor da leitura automática">
  <strong>{health.state==='stalled'?'Atenção à fila de OCR':health.state==='paused'?'Leitura pausada':'Leitura automática'}</strong>
  <p>{health.message}</p>
  {health.lastProgressAt&&<small>Último avanço registrado: {new Date(health.lastProgressAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})} (Brasília).</small>}
 </section>;
}
