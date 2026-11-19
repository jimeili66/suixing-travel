import {escapeHTML as e,button,timelineCardsHTML,planningWarnings,planningWarningMessage} from './render.js?v=place-expand-1';
import {guideToText,stripExpiredWeather} from './ai-guide.js?v=saved-ai-20261116';

const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.date,context.version,context.loadEpoch]):null;
const matches=(result,context)=>result?.tripId===context.tripId && result.date===context.date && result.baseVersion===context.version && Array.isArray(result.stops) && Array.isArray(result.legs);
export function proposalTimeExpired(result,now=Date.now()){
  if(!result?.isProposal || result.dataMode==='DEMO')return false;
  if(result.timeExpired)return true;
  if(result.dataMode!=='LIVE')return false;
  const times=(result.stops || []).filter(stop=>stop.status!=='SKIPPED').map(stop=>Date.parse(stop.plannedStartAt));
  return !times.length || times.some(at=>!Number.isFinite(at)) || Math.min(...times)<=now;
}
export function timelineResultHTML(result,{trip={},canSave=false,pending=false}={}){
  const expired=proposalTimeExpired(result);
  const save=result.isProposal && result.proposalId?button(expired?'出发时间已过，需重新安排':canSave?'保存到今日行程':'仅所有者可保存','ai-itinerary-save','',expired?'disabled data-ai-proposal-expired':!canSave || pending?'disabled':'')+(expired?button('重新设置时间','reset-time'):''):'';
  const warnings=planningWarnings(result.warnings);
  return `<section class="ai-timeline-summary"><div class="ai-advice-label">${result.cached?'已保存的攻略':'DeepSeek AI攻略'} · ${e(result.date)}</div>${result.cached?'<p class="ai-advice-meta">读取保存内容，不消耗AI生成。</p>':''}<h3>${result.isProposal?'今日行程建议 · 尚未保存':'今日逐站攻略'}</h3><p class="ai-plain-text">${e(result.summary || '')}</p><p class="ai-advice-meta">${result.isProposal?'AI建议尚未保存到正式行程，真实路程和开放时间待核实；不是实际导航。':'以下保留正式行程时间、实际记录和锁定节点，仅添加参观建议。'} · ${e(result.generatedAt || '')}</p><div class="ai-timeline-actions">${save}${button('返回原行程','ai-itinerary-original')}${button('重新生成','ai-itinerary-regenerate','',pending?'disabled':'')}${button('复制攻略','ai-itinerary-copy')}</div>${warnings.length?`<ul>${warnings.map(w=>`<li>${e(planningWarningMessage(w))}</li>`).join('')}</ul>`:''}</section>${timelineCardsHTML(result.stops,result.legs,trip,{preview:!!result.isProposal,advice:result.timeline || []})}`;
}
export function timelineStatusHTML(update){
  if(update.status==='IDLE' || update.status==='READY')return '';
  const pending=['LOADING','SAVING'].includes(update.status);
  const placeholder=update.status==='LOADING' && !update.result?'<div class="route-skeleton route-skeleton-itinerary" aria-hidden="true"><i></i><i></i><i></i></div>':'';
  return `<section class="ai-timeline-status${update.status==='ERROR'?' ai-timeline-error':''}" role="${update.status==='ERROR'?'alert':'status'}" aria-live="polite" ${pending?'aria-busy="true"':''}><p>${e(update.message || (update.status==='SAVING'?'正在保存今日行程…':'正在查询天气并生成今日时间轴，请稍候…'))}</p>${placeholder}${update.status==='ERROR'?button(update.operation==='SAVE'?'重试保存':'重试生成',update.operation==='SAVE'?'ai-itinerary-save':'ai-itinerary-regenerate'):''}${button(pending?'取消并返回原行程':'返回原行程','ai-itinerary-original')}</section>`;
}
export function itineraryToText(result){return `${result.isProposal?'AI今日建议 · 尚未保存；交通和开放时间待核实。\n\n':''}${guideToText(result)}`;}
function failureMessage(error){
  if(error.status===409)return '行程版本已变化，请刷新正式行程后重新生成。';
  if(error.code==='DEEPSEEK_NOT_CONFIGURED')return '请在本地 .env 配置 DEEPSEEK_API_KEY 后重试，不需要把密钥粘贴到聊天。';
  if(error.code==='DEEPSEEK_AUTH_FAILED')return 'DeepSeek 认证失败，请检查本地 .env 中的密钥后重试。';
  return error.message || '生成未完成，请稍后重试。';
}
export function createAITimeline({getContext,request,onChange,onWeather,onSaved}={}){
  const cache=new Map();let active=null,sequence=0,visible=null,visibleKey=null,weatherEpoch=0;
  const current=(token,key,controller)=>token===sequence && !controller.signal.aborted && key===identity(getContext());
  return {
    isPending(){return !!active;},
    getResult(){
      if(visibleKey!==identity(getContext()))return null;
      const fresh=stripExpiredWeather(visible);if(fresh!==visible){visible=fresh;cache.set(visibleKey,fresh);}return visible;
    },
    clearWeather(){++weatherEpoch;for(const [key,value] of cache)cache.set(key,{...value,weather:null,weatherAdvice:'',weatherInvalidated:true});if(visible)visible={...visible,weather:null,weatherAdvice:'',weatherInvalidated:true};},
    invalidate({clearCache=false}={}){++sequence;active?.controller.abort();active=null;visible=null;visibleKey=null;if(clearCache)cache.clear();},
    async restore(){
      if(active)return false;
      const context=getContext();if(!context)return false;
      const snapshot={...context},key=identity(snapshot),controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch;
      active={token,controller};
      if(visibleKey!==key){visible=null;visibleKey=null;}
      try{
        const saved=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary?expectedVersion=${encodeURIComponent(snapshot.version)}`,{method:'GET',signal:controller.signal});
        if(!current(token,key,controller) || saved?.status!=='AVAILABLE' || !matches(saved.result,snapshot))return false;
        const response=stripExpiredWeather({...saved.result,cached:true});
        const result=capturedWeatherEpoch!==weatherEpoch?{...response,weather:null,weatherAdvice:'',weatherInvalidated:true}:response;
        visible=result;visibleKey=key;cache.delete(key);cache.set(key,result);while(cache.size>8)cache.delete(cache.keys().next().value);
        if(!result.weatherInvalidated)onWeather?.(result.weather || null);
        onChange?.({status:'READY',result,cached:true});return true;
      }catch{return false;}
      finally{if(active?.token===token)active=null;}
    },
    async run({force=false}={}){
      if(active)return false;
      const context=getContext();if(!context)return false;
      const snapshot={...context},key=identity(snapshot);
      if(visibleKey!==key){visible=null;visibleKey=null;}
      if(!force && cache.has(key)){visible={...stripExpiredWeather(cache.get(key)),cached:true};cache.set(key,visible);visibleKey=key;onChange?.({status:'READY',result:visible,cached:true});return true;}
      const controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch;active={token,controller};
      onChange?.({status:'LOADING',result:visible,message:'正在查询天气并生成今日时间轴，联网搜索可能需要较长时间…'});
      try{
        const response=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary`,{method:'POST',body:{expectedVersion:snapshot.version,...(force?{refresh:true}:{})},signal:controller.signal});
        if(!current(token,key,controller))return false;
        if(!matches(response,snapshot))throw new Error('返回的行程、日期或版本不匹配，本次结果未展示。');
        const weatherChanged=capturedWeatherEpoch!==weatherEpoch;
        const result=weatherChanged?{...response,weather:null,weatherAdvice:'',weatherInvalidated:true}:stripExpiredWeather(response);
        visible=result;visibleKey=key;cache.delete(key);cache.set(key,result);while(cache.size>8)cache.delete(cache.keys().next().value);
        if(!result.weatherInvalidated)onWeather?.(result.weather || null);onChange?.({status:'READY',result:visible,cached:!!result.cached});return true;
      }catch(error){if(current(token,key,controller) && error.name!=='AbortError'){onWeather?.(null);onChange?.({status:'ERROR',result:visible,message:`生成失败：${failureMessage(error)}`});}return false;}
      finally{if(active?.token===token)active=null;}
    },
    async save(){
      if(active || !visible?.isProposal || !visible.proposalId)return false;
      if(proposalTimeExpired(visible)){
        onChange?.({status:'ERROR',operation:'SAVE',result:visible,message:'该建议的出发时间已过，请先重新安排时间或重新生成；已生成攻略仍会保留。'});return false;
      }
      const context=getContext();if(!context || visibleKey!==identity(context) || !matches(visible,context))return false;
      const snapshot={...context},key=identity(snapshot),proposalId=visible.proposalId,controller=new AbortController(),token=++sequence;active={token,controller};
      onChange?.({status:'SAVING',result:visible,message:'正在保存建议到今日正式行程…'});
      try{
        const result=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary/${encodeURIComponent(proposalId)}/apply`,{method:'POST',body:{expectedVersion:snapshot.version},signal:controller.signal});
        if(!current(token,key,controller))return false;
        await onSaved?.(result);return true;
      }catch(error){if(current(token,key,controller) && error.name!=='AbortError')onChange?.({status:'ERROR',operation:'SAVE',result:visible,message:`保存失败：${failureMessage(error)}`});return false;}
      finally{if(active?.token===token)active=null;}
    },
  };
}
