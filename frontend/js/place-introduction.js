import {escapeHTML as e} from './render.js?v=planning-only-20261115';

const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.stopId,context.date,context.version,context.loadEpoch]):null;
export function safePlaceSourceURL(value){
  try{
    if(typeof value!=='string' || !/^https:\/\//i.test(value))return null;
    const url=new URL(value),host=url.hostname.toLowerCase();
    if(url.protocol!=='https:' || url.username || url.password || (url.port && url.port!=='443') || host.length>253 || /^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.') || host.endsWith('.') || /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|private|corp|lan|home|test|invalid|example|onion)$/.test(host) || host.endsWith('.home.arpa'))return null;
    if(host.split('.').some(label=>!label || label.length>63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)))return null;
    return url.href;
  }catch{return null;}
}
function timestamp(value){
  if(!value)return '未提供';
  try{return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));}catch{return '时间待核实';}
}
const list=items=>Array.isArray(items)?items.filter(item=>typeof item==='string' && item.trim()):[];
const retry='<button type="button" data-place-retry>重新查询地点介绍</button>';
export function placeIntroductionHTML({status='LOADING',context={},result,message}={}){
  const selected=`<p class="place-introduction-identity"><b>${e(context.placeName || '所选地点')}</b>${context.city?`<span>${e(context.city)}</span>`:''}</p>`;
  if(status==='LOADING')return `${selected}<p class="place-introduction-status" role="status" aria-live="polite">正在联网查询地点介绍，请稍候…</p><div class="route-skeleton" aria-hidden="true"><i></i><i></i><i></i></div>`;
  if(status==='ERROR')return `${selected}<p class="place-introduction-status place-introduction-error" role="alert">${e(message || '地点介绍查询失败，请稍后重试。')}</p>${retry}`;
  const metadata=`<p class="place-introduction-meta">DeepSeek 联网查询 · AI整理${result?.cached?' · 已缓存资料':''}<br>查询时间（北京时间）：${e(timestamp(result?.generatedAt))}</p>${result?.notice?`<p class="place-introduction-notice">${e(result.notice)}</p>`:''}`;
  if(status==='NOT_FOUND')return `${selected}<p class="place-introduction-status" role="status">${e(result?.reason || '未找到可核验的地点介绍。')}</p>${metadata}${retry}`;
  const highlights=list(result?.highlights),tips=list(result?.visitTips);
  const sources=(Array.isArray(result?.sources)?result.sources:[]).map(source=>({title:source?.title,url:safePlaceSourceURL(source?.url)})).filter(source=>source.url);
  const section=(title,items)=>`<section><h3>${title}</h3>${items.length?`<ul>${items.map(item=>`<li>${e(item)}</li>`).join('')}</ul>`:'<p>暂无可核验资料。</p>'}</section>`;
  return `${selected}<section><h3>地点简介</h3><p class="place-introduction-summary">${e(result?.summary || '暂无可核验资料。')}</p></section>${section('值得看看',highlights)}${section('到访提醒',tips)}<section class="place-introduction-sources"><h3>资料来源</h3>${sources.length?`<ul>${sources.map(source=>`<li><a href="${e(source.url)}" target="_blank" rel="noopener noreferrer">${e(source.title || '查看资料来源')}</a></li>`).join('')}</ul>`:'<p>暂无可核验的 HTTPS 来源链接。</p>'}</section>${metadata}`;
}
function failureMessage(error){
  if(error.status===409)return '行程版本已变化，请关闭窗口，刷新行程后重新查看地点介绍。';
  if(error.status===401)return '登录已失效，请重新登录后查看地点介绍。';
  if(error.status===429)return '地点介绍查询较频繁，请稍后重试（每分钟最多 4 次）。';
  return error.message || '地点介绍查询失败，请稍后重试。';
}
export function createPlaceIntroduction({getContext,request,onChange,onUnauthorized,timeoutMs=60000}={}){
  let active=null,sequence=0;
  return {
    invalidate(){++sequence;active?.controller.abort();active=null;},
    async run({refresh=false}={}){
      if(active)return false;
      const context=getContext();if(!context || !context.accountId || !context.tripId || !context.stopId)return false;
      const snapshot={...context},key=identity(snapshot),controller=new AbortController(),token=++sequence;
      let timedOut=false,timer;
      active={controller,token};onChange?.({status:'LOADING',context:snapshot});
      const current=()=>token===sequence && (!controller.signal.aborted || timedOut) && key===identity(getContext());
      try{
        const cancellation=new Promise((_,reject)=>{
          controller.signal.addEventListener('abort',()=>reject(timedOut?new Error('地点介绍查询超时，请稍后重试。'):Object.assign(new Error('查询已取消'),{name:'AbortError'})),{once:true});
          timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
        });
        const result=await Promise.race([request(`/trips/${encodeURIComponent(snapshot.tripId)}/stops/${encodeURIComponent(snapshot.stopId)}/introduction`,{method:'POST',body:{expectedVersion:snapshot.version,...(refresh?{refresh:true}:{})},signal:controller.signal}),cancellation]);
        if(!current())return false;
        if(!result || result.tripId!==snapshot.tripId || result.stopId!==snapshot.stopId || result.baseVersion!==snapshot.version || !['AVAILABLE','NOT_FOUND'].includes(result.status))throw new Error('地点介绍与当前节点不一致，请关闭窗口后重新查看。');
        onChange?.({status:result.status,context:snapshot,result});return true;
      }catch(error){
        if(current() && error.name!=='AbortError'){
          onChange?.({status:'ERROR',context:snapshot,message:failureMessage(error)});
          if(error.status===401)onUnauthorized?.(error);
        }
        return false;
      }finally{clearTimeout(timer);if(active?.token===token)active=null;}
    },
  };
}
export function mountPlaceIntroduction(element,{getContext,request,onUnauthorized}={}){
  const body=element.querySelector('[data-place-introduction]');let disposed=false;
  const controller=createPlaceIntroduction({getContext,request,onUnauthorized,onChange:update=>{
    if(disposed)return;
    body.setAttribute('aria-busy',String(update.status==='LOADING'));
    body.innerHTML=placeIntroductionHTML(update);
  }});
  const onClick=event=>{if(event.target.closest('[data-place-retry]')){event.preventDefault();void controller.run({refresh:true});}};
  element.addEventListener('click',onClick);void controller.run();
  return ()=>{disposed=true;controller.invalidate();element.removeEventListener('click',onClick);};
}
