import {escapeHTML as e,button,timelineCardsHTML,planningWarnings,planningWarningMessage} from './render.js?v=saved-place-photo-2';
import {guideToText,stripExpiredWeather} from './ai-guide.js?v=ai-wait-1';

export const MAX_AI_WAIT_SECONDS=60;

export function waitingStage(elapsedSeconds=0,maxWaitSeconds=MAX_AI_WAIT_SECONDS){
  const limit=Math.max(1,Math.round(maxWaitSeconds || MAX_AI_WAIT_SECONDS));
  const elapsed=Math.max(0,Math.floor(elapsedSeconds || 0));
  const percent=Math.min(95,Math.max(8,Math.round((elapsed/limit)*95)));
  let stageIndex=1,stageLabel='步骤 1/3 · 正在核实天气与当天可用窗口…',hint='原有行程保持不变，等待期间随时可取消返回。';
  if(elapsed>=40){
    stageIndex=3;stageLabel='步骤 3/3 · 仍在等待模型收尾校验，即将达到总时限…';
    hint=`将在 ${limit} 秒总时限内自动结束，也可现在取消返回原行程。`;
  }else if(elapsed>=20){
    stageIndex=3;stageLabel='步骤 3/3 · 正在校验格式与时间衔接（如需修正会自动重试一次）…';
    hint=`总等待时间不超过 ${limit} 秒，不会无限卡住，随时可取消返回。`;
  }else if(elapsed>=6){
    stageIndex=2;stageLabel='步骤 2/3 · 正在规划景点顺序与停留时长…';
    hint='原有行程保持不变，生成后会先预览，不会自动覆盖。';
  }
  return {
    elapsedSeconds:elapsed,maxWaitSeconds:limit,stageIndex,stageTotal:3,
    stageLabel,message:stageLabel,hint,percent,
    elapsedText:`已等待 ${elapsed} 秒 / 上限 ${limit} 秒`,
  };
}

export function failureDetails(error){
  if(error?.status===409)return {kind:'CONFLICT',title:'行程已更新',message:'行程版本已变化，请刷新正式行程后重新生成。'};
  if(error?.code==='DEEPSEEK_NOT_CONFIGURED')return {kind:'CONFIG',title:'尚未配置',message:'请在本地 .env 配置 DEEPSEEK_API_KEY 后重试，不需要把密钥粘贴到聊天。'};
  if(error?.code==='DEEPSEEK_AUTH_FAILED')return {kind:'AUTH',title:'认证失败',message:'DeepSeek 认证失败，请检查本地 .env 中的密钥后重试。'};
  if(error?.code==='DEEPSEEK_TIMEOUT' || error?.status===504)return {kind:'TIMEOUT',title:'生成超时',message:error?.message || 'AI 攻略生成超时（已达总等待上限），原有行程未变化，请稍后重试。'};
  if(error?.code==='AI_ITINERARY_INVALID' || error?.code==='DEEPSEEK_INVALID_RESPONSE')return {kind:'INCOMPLETE',title:'输出不完整',message:error?.message || 'AI 输出不完整或格式未通过校验，原有行程未变化，请重新生成。'};
  return {kind:'ERROR',title:'生成未完成',message:error?.message || '生成未完成，请稍后重试。'};
}

const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.date,context.version,context.loadEpoch]):null;
const matches=(result,context)=>result?.tripId===context.tripId && result.date===context.date && result.baseVersion===context.version && Array.isArray(result.stops) && Array.isArray(result.legs);
export function proposalTimeExpired(result,now=Date.now()){
  if(!result?.isProposal || result.dataMode==='DEMO')return false;
  if(result.timeExpired)return true;
  if(result.dataMode!=='LIVE')return false;
  const times=(result.stops || []).filter(stop=>stop.status!=='SKIPPED').map(stop=>Date.parse(stop.plannedStartAt));
  return !times.length || times.some(at=>!Number.isFinite(at)) || Math.min(...times)<=now;
}
function formatGeneratedAt(value){
  if(!value)return '';
  try{
    return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));
  }catch{return String(value);}
}
export function timelineResultHTML(result,{trip={},canSave=false,pending=false}={}){
  const expired=proposalTimeExpired(result);
  const save=result.isProposal && result.proposalId?button(expired?'出发时间已过，需重新安排':canSave?'保存到今日行程':'仅所有者可保存','ai-itinerary-save','',expired?'disabled data-ai-proposal-expired':!canSave || pending?'disabled':'')+(expired?button('重新设置时间','reset-time'):''):'';
  const warnings=planningWarnings(result.warnings);
  const generatedAt=formatGeneratedAt(result.generatedAt);
  const cards=timelineCardsHTML(result.stops,result.legs,trip,{preview:!!result.isProposal,advice:result.timeline || []});
  if(!result.isProposal){
    const label=result.cached?'已保存的攻略':'DeepSeek AI攻略';
    const meta=`${result.cached?'读取保存内容，不消耗AI生成 · ':''}以下保留正式行程时间、实际记录和锁定节点，仅添加参观建议。${generatedAt?` · 更新于 ${generatedAt}`:''}`;
    return `<details class="ai-timeline-summary ai-timeline-compact" data-ai-saved-summary><summary class="ai-summary-bar"><span class="ai-summary-bar-main"><span class="ai-advice-label">${label}</span><span class="ai-summary-preview">${e(result.summary || '今日逐站攻略')}</span></span><span class="ai-summary-toggle" aria-hidden="true"><span class="ai-toggle-closed">展开攻略 ▾</span><span class="ai-toggle-open">收起攻略 ▴</span></span></summary><div class="ai-summary-body"><h3>今日逐站攻略</h3><p class="ai-plain-text">${e(result.summary || '')}</p><p class="ai-advice-meta">${e(meta)}</p><div class="ai-timeline-actions">${button('复制攻略','ai-itinerary-copy')}${button('重新生成','ai-itinerary-regenerate','',pending?'disabled':'')}${button('隐藏攻略','ai-itinerary-original')}</div>${warnings.length?`<ul>${warnings.map(w=>`<li>${e(planningWarningMessage(w))}</li>`).join('')}</ul>`:''}</div></details>${cards}`;
  }
  return `<section class="ai-timeline-summary"><div class="ai-advice-label">${result.cached?'已保存的攻略':'DeepSeek AI攻略'} · ${e(result.date)}</div>${result.cached?'<p class="ai-advice-meta">读取保存内容，不消耗AI生成。</p>':''}<h3>今日行程建议 · 尚未保存</h3><p class="ai-plain-text">${e(result.summary || '')}</p><p class="ai-advice-meta">AI建议尚未保存到正式行程，真实路程和开放时间待核实；不是实际导航。${generatedAt?` · ${e(generatedAt)}`:''}</p><div class="ai-timeline-actions">${save}${button('返回原行程','ai-itinerary-original')}${button('重新生成','ai-itinerary-regenerate','',pending?'disabled':'')}${button('复制攻略','ai-itinerary-copy')}</div>${warnings.length?`<ul>${warnings.map(w=>`<li>${e(planningWarningMessage(w))}</li>`).join('')}</ul>`:''}</section>${cards}`;
}
export function timelineStatusHTML(update){
  if(update.status==='IDLE' || update.status==='READY')return '';
  const pending=['LOADING','SAVING'].includes(update.status);
  if(update.status==='LOADING'){
    const stage=waitingStage(update.elapsedSeconds ?? 0,update.maxWaitSeconds ?? MAX_AI_WAIT_SECONDS);
    const placeholder=!update.result?'<div class="route-skeleton route-skeleton-itinerary" aria-hidden="true"><i></i><i></i><i></i></div>':'';
    return `<section class="ai-timeline-status ai-timeline-loading" data-ai-status-panel data-ai-loading-status="true" tabindex="-1" role="status" aria-live="polite" aria-busy="true"><div class="ai-wait-head"><span class="ai-wait-badge"><i class="ai-wait-dot" aria-hidden="true"></i><span data-ai-stage>${e(update.message || stage.stageLabel)}</span></span><span class="ai-wait-elapsed num" data-ai-elapsed>${e(stage.elapsedText)}</span></div><div class="ai-wait-bar" role="progressbar" aria-label="AI攻略生成等待进度" aria-valuemin="0" aria-valuemax="${stage.maxWaitSeconds}" aria-valuenow="${stage.elapsedSeconds}" data-ai-progressbar><i data-ai-progress style="width:${stage.percent}%"></i></div><p class="ai-wait-hint" data-ai-wait-hint>${e(update.hint || stage.hint)}</p>${placeholder}<div class="ai-timeline-status-actions">${button('取消并返回原行程','ai-itinerary-original')}</div></section>`;
  }
  if(update.status==='SAVING'){
    return `<section class="ai-timeline-status ai-timeline-loading" data-ai-status-panel tabindex="-1" role="status" aria-live="polite" aria-busy="true"><p>${e(update.message || '正在保存今日行程…')}</p><div class="ai-timeline-status-actions">${button('取消并返回原行程','ai-itinerary-original')}</div></section>`;
  }
  const errorKind=update.errorKind || 'ERROR';
  const errorTitle=update.errorTitle || (update.operation==='SAVE'?'保存未完成':'生成未完成');
  return `<section class="ai-timeline-status ai-timeline-error" data-ai-status-panel data-ai-error-kind="${e(errorKind)}" tabindex="-1" role="alert" aria-live="assertive"><div class="ai-error-head"><span class="ai-error-badge">${e(errorTitle)}</span></div><p>${e(update.message || '生成未完成，请稍后重试。')}</p><div class="ai-timeline-status-actions">${button(update.operation==='SAVE'?'重试保存':'重试生成',update.operation==='SAVE'?'ai-itinerary-save':'ai-itinerary-regenerate')}${button('返回原行程','ai-itinerary-original')}</div></section>`;
}
export function itineraryToText(result){return `${result.isProposal?'AI今日建议 · 尚未保存；交通和开放时间待核实。\n\n':''}${guideToText(result)}`;}
function failureMessage(error){return failureDetails(error).message;}
export function createAITimeline({getContext,request,onChange,onWeather,onSaved,tickMs=1000,maxWaitSeconds=MAX_AI_WAIT_SECONDS,now=()=>Date.now()}={}){
  const cache=new Map();let active=null,sequence=0,visible=null,visibleKey=null,weatherEpoch=0,timer=null,cancelledKey=null;
  const current=(token,key,controller)=>token===sequence && !controller.signal.aborted && key===identity(getContext());
  const stopTimer=()=>{if(timer!==null){clearInterval(timer);timer=null;}};
  return {
    isPending(){return !!active;},
    getResult(){
      if(visibleKey!==identity(getContext()))return null;
      const fresh=stripExpiredWeather(visible);if(fresh!==visible){visible=fresh;cache.set(visibleKey,fresh);}return visible;
    },
    clearWeather(){++weatherEpoch;for(const [key,value] of cache)cache.set(key,{...value,weather:null,weatherAdvice:'',weatherInvalidated:true});if(visible)visible={...visible,weather:null,weatherAdvice:'',weatherInvalidated:true};},
    invalidate({clearCache=false}={}){
      ++sequence;stopTimer();
      if(active?.kind==='run' && !clearCache)cancelledKey=active.key;
      else if(clearCache)cancelledKey=null;
      active?.controller.abort();active=null;visible=null;visibleKey=null;
      if(clearCache)cache.clear();
    },
    async restore(){
      if(active)return false;
      const context=getContext();if(!context)return false;
      const snapshot={...context},key=identity(snapshot),controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch;
      active={token,controller,key,kind:'restore'};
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
      const supersede=cancelledKey===key;
      if(supersede)cancelledKey=null;
      if(!force && !supersede && cache.has(key)){visible={...stripExpiredWeather(cache.get(key)),cached:true};cache.set(key,visible);visibleKey=key;onChange?.({status:'READY',result:visible,cached:true});return true;}
      const controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch,startedAt=now();active={token,controller,key,kind:'run'};
      const initialStage=waitingStage(0,maxWaitSeconds);
      onChange?.({status:'LOADING',result:visible,...initialStage});
      stopTimer();
      if(tickMs>0){
        timer=setInterval(()=>{
          if(!current(token,key,controller)){stopTimer();return;}
          const elapsed=Math.max(0,Math.floor((now()-startedAt)/1000));
          onChange?.({status:'LOADING',tickOnly:true,result:visible,...waitingStage(elapsed,maxWaitSeconds)});
        },tickMs);
        timer.unref?.();
      }
      try{
        const response=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary`,{method:'POST',body:{expectedVersion:snapshot.version,...(force?{refresh:true}:{}),...(supersede?{supersede:true}:{})},signal:controller.signal});
        if(!current(token,key,controller))return false;
        if(!matches(response,snapshot))throw new Error('返回的行程、日期或版本不匹配，本次结果未展示。');
        stopTimer();
        const weatherChanged=capturedWeatherEpoch!==weatherEpoch;
        const result=weatherChanged?{...response,weather:null,weatherAdvice:'',weatherInvalidated:true}:stripExpiredWeather(response);
        visible=result;visibleKey=key;cache.delete(key);cache.set(key,result);while(cache.size>8)cache.delete(cache.keys().next().value);
        if(!result.weatherInvalidated)onWeather?.(result.weather || null);onChange?.({status:'READY',result:visible,cached:!!result.cached});return true;
      }catch(error){
        stopTimer();
        if(current(token,key,controller) && error.name!=='AbortError'){
          onWeather?.(null);
          const details=failureDetails(error);
          onChange?.({status:'ERROR',result:visible,errorKind:details.kind,errorTitle:details.title,message:`生成失败：${details.message}`});
        }
        return false;
      }
      finally{if(active?.token===token){stopTimer();active=null;}}
    },
    async save(){
      if(active || !visible?.isProposal || !visible.proposalId)return false;
      if(proposalTimeExpired(visible)){
        onChange?.({status:'ERROR',operation:'SAVE',errorKind:'EXPIRED',errorTitle:'出发时间已过',result:visible,message:'该建议的出发时间已过，请先重新安排时间或重新生成；已生成攻略仍会保留。'});return false;
      }
      const context=getContext();if(!context || visibleKey!==identity(context) || !matches(visible,context))return false;
      const snapshot={...context},key=identity(snapshot),proposalId=visible.proposalId,controller=new AbortController(),token=++sequence;active={token,controller};
      onChange?.({status:'SAVING',result:visible,message:'正在保存建议到今日正式行程…'});
      try{
        const result=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary/${encodeURIComponent(proposalId)}/apply`,{method:'POST',body:{expectedVersion:snapshot.version},signal:controller.signal});
        if(!current(token,key,controller))return false;
        await onSaved?.(result);return true;
      }catch(error){if(current(token,key,controller) && error.name!=='AbortError')onChange?.({status:'ERROR',operation:'SAVE',errorKind:failureDetails(error).kind,errorTitle:'保存未完成',result:visible,message:`保存失败：${failureMessage(error)}`});return false;}
      finally{if(active?.token===token)active=null;}
    },
  };
}
