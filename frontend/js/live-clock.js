const formatter=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});
let previewAt=null;
export function setClockPreview(at){
  if(at!==null && !Number.isFinite(new Date(at).getTime()))throw new Error('模拟时间无效');
  previewAt=at;
}

export function renderLiveClock(root=document,now=Date.now()){
  const text=formatter.format(new Date(now));
  root.querySelectorAll('#clockTime').forEach(element=>{
    if(element.textContent!==text)element.textContent=text;
  });
  const tripTime=previewAt?formatter.format(new Date(previewAt)):text;
  root.querySelectorAll('.now-time').forEach(element=>{if(element.textContent!==tripTime)element.textContent=tripTime;});
}

export function startLiveClock({root=document,now=Date.now,onTick,setInterval=globalThis.setInterval,clearInterval=globalThis.clearInterval}={}){
  let timer=null;
  const tick=()=>{const current=now();renderLiveClock(root,current);onTick?.(current);};
  const pause=()=>{if(timer!==null){clearInterval(timer);timer=null;}};
  const resume=()=>{
    pause();
    if(root.visibilityState==='hidden')return;
    tick();timer=setInterval(tick,1000);
  };
  root.addEventListener('visibilitychange',resume);
  root.defaultView?.addEventListener('pageshow',resume);
  root.defaultView?.addEventListener('pagehide',pause);
  resume();
  return ()=>{
    pause();root.removeEventListener('visibilitychange',resume);
    root.defaultView?.removeEventListener('pageshow',resume);
    root.defaultView?.removeEventListener('pagehide',pause);
  };
}
