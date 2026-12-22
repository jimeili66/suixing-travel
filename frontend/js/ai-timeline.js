import {escapeHTML as e,button,timelineCardsHTML,planningWarnings,planningWarningMessage} from './render.js?v=multi-day-ui-1';
import {guideToText,stripExpiredWeather} from './ai-guide.js?v=recovery1';

export const MAX_AI_WAIT_SECONDS=90;

export function waitingStage(elapsedSeconds=0,maxWaitSeconds=MAX_AI_WAIT_SECONDS){
  const limit=Math.max(1,Math.round(maxWaitSeconds || MAX_AI_WAIT_SECONDS));
  const elapsed=Math.max(0,Math.floor(elapsedSeconds || 0));
  const percent=Math.min(95,Math.max(8,Math.round((elapsed/limit)*95)));
  let stageIndex=1,stageLabel='步骤 1/3 · 正在核实天气与当天可用窗口…',hint='原有行程保持不变，等待期间随时可取消返回。';
  if(elapsed>=Math.max(40,Math.round(limit*0.66))){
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
  if(error?.status===401)return {kind:'SESSION',title:'登录已过期',message:'请重新登录后继续。'};
  if(error?.code==='DEEPSEEK_BALANCE_LOW')return {kind:'CONFIG',title:'智能规划暂不可用',message:'可先手动添加地点，或联系网站管理员。'};
  if(error?.status===0)return {kind:'NETWORK',title:'网络连接中断',message:'连接恢复后请先刷新行程，查看已有结果。'};
  if(error?.status===429 || error?.code==='DEEPSEEK_RATE_LIMITED')return {kind:'BUSY',title:'请求较多',message:'请稍后再试，已生成的内容会保留。'};
  if(error?.status===409)return {kind:'CONFLICT',title:'行程已更新',message:'行程版本已变化，请刷新正式行程后重新生成。'};
  if(error?.code==='NO_LOCAL_ROUTE')return {kind:'LOCAL',title:'没有可用的内置路线',message:error.message};
  if(error?.code==='DEEPSEEK_NOT_CONFIGURED')return {kind:'CONFIG',title:'尚未配置',message:'AI 攻略需要配置 DeepSeek。可手动添加地点或使用首页的自选景点规划。'};
  if(error?.code==='DEEPSEEK_AUTH_FAILED')return {kind:'AUTH',title:'认证失败',message:'智能规划暂不可用，请联系网站管理员。'};
  if(error?.code==='DEEPSEEK_TIMEOUT' || error?.status===504)return {kind:'TIMEOUT',title:'生成超时',message:error?.message || 'AI 攻略生成超时（已达总等待上限），原有行程未变化，请稍后重试。'};
  if(error?.code==='AI_ITINERARY_INVALID' || error?.code==='DEEPSEEK_INVALID_RESPONSE')return {kind:'INCOMPLETE',title:'输出不完整',message:error?.message || 'AI 输出不完整或格式未通过校验，原有行程未变化，请重新生成。'};
  return {kind:'ERROR',title:'生成未完成',message:error?.message || '生成未完成，请稍后重试。'};
}

const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.date,context.version,context.loadEpoch]):null;
const dayKey=context=>context?`${context.tripId}:${context.date}`:null;
const matches=(result,context)=>result?.tripId===context.tripId && result.date===context.date && result.baseVersion===context.version && Array.isArray(result.stops) && Array.isArray(result.legs);
const sameAccountTripVersion=(a,b)=>!!a && !!b && a.accountId===b.accountId && a.tripId===b.tripId && a.version===b.version;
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
  const local=result.provider==='LOCAL';
  const expired=proposalTimeExpired(result);
  const save=result.isProposal && result.proposalId?button(expired?'出发时间已过，需重新安排':canSave?'保存到今日行程':'仅所有者可保存','ai-itinerary-save','',expired?'disabled data-ai-proposal-expired':!canSave || pending?'disabled':'')+(expired?button('重新设置时间','reset-time'):''):'';
  const warnings=planningWarnings(result.warnings);
  const generatedAt=formatGeneratedAt(result.generatedAt);
  const cards=timelineCardsHTML(result.stops,result.legs,trip,{preview:!!result.isProposal,advice:result.timeline || []});
  if(!result.isProposal){
    const label=local?'备用路线':result.cached?'已保存的攻略':'DeepSeek AI攻略';
    const meta=`${result.cached?'读取保存内容，不消耗AI生成 · ':''}以下保留正式行程时间、实际记录和锁定节点，仅添加参观建议。${generatedAt?` · 更新于 ${generatedAt}`:''}`;
    return `<details class="ai-timeline-summary ai-timeline-compact" data-ai-saved-summary><summary class="ai-summary-bar"><span class="ai-summary-bar-main"><span class="ai-advice-label">${label}</span><span class="ai-summary-preview">${e(result.summary || '今日逐站攻略')}</span></span><span class="ai-summary-toggle" aria-hidden="true"><span class="ai-toggle-closed">展开攻略 ▾</span><span class="ai-toggle-open">收起攻略 ▴</span></span></summary><div class="ai-summary-body"><h3>今日逐站攻略</h3><p class="ai-plain-text">${e(result.summary || '')}</p><p class="ai-advice-meta">${e(meta)}</p><div class="ai-timeline-actions">${button('复制攻略','ai-itinerary-copy')}${button('重新生成','ai-itinerary-regenerate','',pending?'disabled':'')}${button('隐藏攻略','ai-itinerary-original')}</div>${warnings.length?`<ul>${warnings.map(w=>`<li>${e(planningWarningMessage(w))}</li>`).join('')}</ul>`:''}</div></details>${cards}`;
  }
  return `<section class="ai-timeline-summary"><div class="ai-advice-label">${local?'备用路线':result.cached?'已保存的攻略':'DeepSeek AI攻略'} · ${e(result.date)}</div>${result.refreshFailed?'<p role="status">本次生成未完成，已保留之前的方案。</p>':result.cached?'<p class="ai-advice-meta">读取保存内容，不消耗AI生成。</p>':''}<h3>今日行程建议 · 尚未保存</h3><p class="ai-plain-text">${e(result.summary || '')}</p><p class="ai-advice-meta">${local?'备用路线':'AI建议'}尚未保存到正式行程，真实路程和开放时间待核实；不是实际导航。${generatedAt?` · ${e(generatedAt)}`:''}</p><div class="ai-timeline-actions">${save}${button('返回原行程','ai-itinerary-original')}${button('重新生成','ai-itinerary-regenerate','',pending?'disabled':'')}${button('复制攻略','ai-itinerary-copy')}</div>${warnings.length?`<ul>${warnings.map(w=>`<li>${e(planningWarningMessage(w))}</li>`).join('')}</ul>`:''}</section>${cards}`;
}
export function timelineStatusHTML(update){
  if(update.status==='IDLE' || update.status==='READY')return '';
  const pending=['LOADING','SAVING'].includes(update.status);
  if(update.status==='LOADING'){
    const stage=waitingStage(update.elapsedSeconds ?? 0,update.maxWaitSeconds ?? MAX_AI_WAIT_SECONDS);
    const placeholder=!update.result?'<div class="route-skeleton route-skeleton-itinerary" aria-hidden="true"><i></i><i></i><i></i></div>':'';
    return `<section class="ai-timeline-status ai-timeline-loading" data-ai-status-panel data-ai-loading-status="true" tabindex="-1" role="status" aria-live="polite" aria-busy="true"><div class="ai-wait-head"><span class="ai-wait-badge"><i class="ai-wait-dot" aria-hidden="true"></i><span data-ai-stage>${e(update.message || stage.stageLabel)}</span></span><span class="ai-wait-elapsed num" data-ai-elapsed>${e(stage.elapsedText)}</span></div><div class="ai-wait-bar" role="progressbar" aria-label="AI攻略生成等待进度" aria-valuemin="0" aria-valuemax="${stage.maxWaitSeconds}" aria-valuenow="${stage.elapsedSeconds}" data-ai-progressbar><i data-ai-progress style="width:${stage.percent}%"></i></div><p class="ai-wait-hint" data-ai-wait-hint>${e(update.hint || stage.hint)}</p>${placeholder}<div class="ai-timeline-status-actions">${button('刷新重试','ai-itinerary-refresh')}${button('取消并返回原行程','ai-itinerary-original')}</div></section>`;
  }
  if(update.status==='SAVING'){
    return `<section class="ai-timeline-status ai-timeline-loading" data-ai-status-panel tabindex="-1" role="status" aria-live="polite" aria-busy="true"><p>${e(update.message || '正在保存今日行程…')}</p><div class="ai-timeline-status-actions">${button('取消并返回原行程','ai-itinerary-original')}</div></section>`;
  }
  const errorKind=update.errorKind || 'ERROR';
  if(errorKind==='LOCAL'){
    return `<section class="ai-timeline-status" role="status"><p>${e(update.message)}</p><div class="ai-timeline-status-actions">${button('添加第一站','add-stop')}${button('返回原行程','ai-itinerary-original')}</div></section>`;
  }
  const errorTitle=update.errorTitle || (update.operation==='SAVE'?'保存未完成':'生成未完成');
  return `<section class="ai-timeline-status ai-timeline-error" data-ai-status-panel data-ai-error-kind="${e(errorKind)}" tabindex="-1" role="alert" aria-live="assertive"><div class="ai-error-head"><span class="ai-error-badge">${e(errorTitle)}</span></div><p>${e(update.message || '生成未完成，请稍后重试。')}</p><div class="ai-timeline-status-actions">${errorKind==='SESSION'?button('重新登录','auth'):['NETWORK','CONFLICT','UNCERTAIN'].includes(errorKind)?button('刷新行程','refresh'):button(update.operation==='SAVE'?'重试保存':'重试生成',update.operation==='SAVE'?'ai-itinerary-save':'ai-itinerary-regenerate')}${button('返回原行程','ai-itinerary-original')}</div></section>`;
}
export function itineraryToText(result){
  if(result.provider==='LOCAL')return ['备用路线 · '+result.date,result.notice,...result.stops.map(s=>[s.plannedStartAt,s.plannedEndAt].map(t=>new Date(Date.parse(t)+28800000).toISOString().slice(11,16)).join('–')+' '+s.title)].join('\n');
  return `${result.isProposal?'AI今日建议 · 尚未保存；交通和开放时间待核实。\n\n':''}${guideToText(result)}`;}
function failureMessage(error){return failureDetails(error).message;}
export function createAITimeline({getContext,request,onChange,onWeather,onSaved,onDayStatusChange,tickMs=1000,maxWaitSeconds=MAX_AI_WAIT_SECONDS,now=()=>Date.now()}={}){
  const slots=new Map();
  async function bounded(path,options,ms){
    const timeout=new AbortController();
    let timer;
    const abort=()=>timeout.abort();
    options.signal.addEventListener('abort',abort,{once:true});
    const signal=timeout.signal;
    const limit=new Promise((_,reject)=>{
      timer=setTimeout(()=>{
        reject(Object.assign(new Error('连接超时，请刷新行程查看是否已有结果。'),{status:504}));
        timeout.abort();
      },ms);
    });
    try{return await Promise.race([request(path,{...options,signal}),limit]);}
    finally{clearTimeout(timer);options.signal.removeEventListener('abort',abort);}
  }
  let sequence=0,weatherEpoch=0;

  const ensureSlot=key=>{
    let slot=slots.get(key);
    if(!slot){
      slot={key,accountId:null,tripId:null,date:null,version:null,active:null,result:null,visibleEpoch:null,timer:null,cancelled:false,startedAt:0,error:null};
      slots.set(key,slot);
    }
    return slot;
  };
  const stopSlotTimer=slot=>{if(slot?.timer!=null){clearInterval(slot.timer);slot.timer=null;}};
  const currentSlot=()=>{
    const ctx=getContext();
    const key=dayKey(ctx);
    return key?slots.get(key) || null:null;
  };
  const isViewed=snapshot=>identity(getContext())===identity(snapshot);
  const isSameDayLive=(slot,token,snapshot,controller)=>{
    if(slot.active?.token!==token || controller.signal.aborted)return false;
    const ctx=getContext();
    if(!ctx)return false;
    if(!sameAccountTripVersion(snapshot,ctx))return false;
    if(ctx.date===snapshot.date && ctx.loadEpoch!==snapshot.loadEpoch)return false;
    return true;
  };
  const notifyDayStatus=(tripId,date)=>{
    onDayStatusChange?.({tripId,date,status:getDayAiStatus(tripId,date)});
  };
  function getDayAiStatus(tripId,date){
    if(!tripId || !date)return null;
    const ctx=getContext();
    const slot=slots.get(`${tripId}:${date}`);
    if(!slot)return null;
    if(ctx && (slot.accountId!==ctx.accountId || slot.tripId!==ctx.tripId || slot.version!==ctx.version))return null;
    if(slot.active?.kind==='run')return 'generating';
    if(slot.result && slot.result.tripId===tripId && slot.result.date===date && (!ctx || slot.result.baseVersion===ctx.version))return 'ready';
    return null;
  }
  function abortSlot(slot,{clearResult=true,markCancelled=false}={}){
    if(!slot)return;
    stopSlotTimer(slot);
    if(markCancelled && slot.active?.kind==='run')slot.cancelled=true;
    slot.active?.controller.abort();
    slot.active=null;
    if(clearResult){slot.result=null;slot.visibleEpoch=null;slot.error=null;}
    if(slot.tripId && slot.date)notifyDayStatus(slot.tripId,slot.date);
  }
  function invalidateAll({clearCache=true}={}){
    ++sequence;
    for(const slot of slots.values()){
      stopSlotTimer(slot);
      slot.active?.controller.abort();
      slot.active=null;
      slot.cancelled=false;
      if(clearCache){slot.result=null;slot.visibleEpoch=null;slot.error=null;}
    }
    if(clearCache)slots.clear();
  }

  function getReadyProposals(tripId){
    if(!tripId)return [];
    const ctx=getContext();
    const out=[];
    for(const slot of slots.values()){
      if(slot.tripId!==tripId || !slot.result?.isProposal || !slot.result.proposalId)continue;
      if(ctx && (slot.accountId!==ctx.accountId || slot.version!==ctx.version))continue;
      if(slot.result.tripId!==tripId || (ctx && slot.result.baseVersion!==ctx.version))continue;
      if(proposalTimeExpired(slot.result))continue;
      out.push({date:slot.date,proposalId:slot.result.proposalId});
    }
    return out.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  }
  return {
    isPending(tripId=null,date=null){
      if(tripId && date)return Boolean(slots.get(`${tripId}:${date}`)?.active);
      return Boolean(currentSlot()?.active);
    },
    getDayAiStatus,
    getReadyProposals,
    getResult(){
      const ctx=getContext();
      if(!ctx)return null;
      const slot=slots.get(dayKey(ctx));
      if(!slot?.result)return null;
      if(slot.accountId!==ctx.accountId || slot.tripId!==ctx.tripId || slot.date!==ctx.date || slot.version!==ctx.version)return null;
      if(slot.visibleEpoch!==ctx.loadEpoch)return null;
      const fresh=stripExpiredWeather(slot.result);
      if(fresh!==slot.result)slot.result=fresh;
      return slot.result;
    },
    clearWeather(){
      ++weatherEpoch;
      for(const slot of slots.values()){
        if(slot.result)slot.result={...slot.result,weather:null,weatherAdvice:'',weatherInvalidated:true};
      }
    },
    invalidate({clearCache=false}={}){
      ++sequence;
      if(clearCache){
        invalidateAll({clearCache:true});
        return;
      }
      const slot=currentSlot();
      if(slot){
        abortSlot(slot,{clearResult:true,markCancelled:true});
      }
    },
    invalidateAll,
    async restore(){
      const context=getContext();if(!context)return false;
      const key=dayKey(context);
      const slot=ensureSlot(key);
      if(slot.accountId!==context.accountId || slot.tripId!==context.tripId || slot.version!==context.version){
        abortSlot(slot,{clearResult:true,markCancelled:false});
        slot.accountId=context.accountId;slot.tripId=context.tripId;slot.date=context.date;slot.version=context.version;
      }
      if(slot.active?.kind==='run'){
        slot.active.snapshot.loadEpoch=context.loadEpoch;
        const elapsed=Math.max(0,Math.floor((now()-slot.startedAt)/1000));
        onChange?.({status:'LOADING',result:slot.result,...waitingStage(elapsed,maxWaitSeconds)});
        return true;
      }
      if(slot.active?.kind==='restore')abortSlot(slot,{clearResult:false});
      if(slot.active)return false;
      if(slot.result && matches(slot.result,context)){
        const fresh=stripExpiredWeather({...slot.result,cached:true});
        slot.result=fresh;
        slot.visibleEpoch=context.loadEpoch;
        if(!fresh.weatherInvalidated)onWeather?.(fresh.weather || null);
        onChange?.({status:'READY',result:fresh,cached:true});
        notifyDayStatus(context.tripId,context.date);
        return true;
      }
      const snapshot={...context},controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch;
      slot.accountId=snapshot.accountId;slot.tripId=snapshot.tripId;slot.date=snapshot.date;slot.version=snapshot.version;
      slot.active={token,controller,kind:'restore'};
      try{
        const saved=await bounded(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary?expectedVersion=${encodeURIComponent(snapshot.version)}`,{method:'GET',signal:controller.signal},8000);
        if(slot.active?.token!==token || controller.signal.aborted || !isViewed(snapshot))return false;
        if(saved?.status!=='AVAILABLE'||!matches(saved.result,snapshot)){
          if(slot.error)onChange?.({status:'ERROR',errorKind:slot.error.kind,errorTitle:slot.error.title,message:slot.error.message});
          return false;
        }
        const response=stripExpiredWeather({...saved.result,cached:true});
        const result=capturedWeatherEpoch!==weatherEpoch?{...response,weather:null,weatherAdvice:'',weatherInvalidated:true}:response;
        slot.result=result;slot.visibleEpoch=snapshot.loadEpoch;
        if(!result.weatherInvalidated)onWeather?.(result.weather || null);
        onChange?.({status:'READY',result,cached:true});
        notifyDayStatus(snapshot.tripId,snapshot.date);
        return true;
      }catch{return false;}
      finally{if(slot.active?.token===token)slot.active=null;}
    },
    async run({force=false,targetContext=null}={}){
      const context=targetContext || getContext();if(!context)return false;
      const snapshot={...context},key=dayKey(snapshot);
      const slot=ensureSlot(key);
      if(slot.accountId!==snapshot.accountId || slot.tripId!==snapshot.tripId || slot.version!==snapshot.version){
        abortSlot(slot,{clearResult:true,markCancelled:false});
        slot.accountId=snapshot.accountId;slot.tripId=snapshot.tripId;slot.date=snapshot.date;slot.version=snapshot.version;
        slot.cancelled=false;
      }
      if(slot.active?.kind==='restore')abortSlot(slot,{clearResult:false});
      if(slot.active)return false;
      const supersede=slot.cancelled;
      if(supersede)slot.cancelled=false;
      if(!force && !supersede && slot.result && matches(slot.result,snapshot)){
        slot.result={...stripExpiredWeather(slot.result),cached:true};
        slot.visibleEpoch=snapshot.loadEpoch;
        if(isViewed(snapshot))onChange?.({status:'READY',result:slot.result,cached:true});
        notifyDayStatus(snapshot.tripId,snapshot.date);
        return true;
      }
      const controller=new AbortController(),token=++sequence,capturedWeatherEpoch=weatherEpoch,startedAt=now();
      slot.active={token,controller,kind:'run',snapshot};
      slot.startedAt=startedAt;
      slot.error=null;
      const initialStage=waitingStage(0,maxWaitSeconds);
      if(isViewed(snapshot))onChange?.({status:'LOADING',result:slot.result,...initialStage});
      notifyDayStatus(snapshot.tripId,snapshot.date);
      stopSlotTimer(slot);
      if(tickMs>0){
        slot.timer=setInterval(()=>{
          if(!isSameDayLive(slot,token,snapshot,controller)){stopSlotTimer(slot);return;}
          const ctx=getContext();
          if(ctx && ctx.date===snapshot.date && ctx.tripId===snapshot.tripId && ctx.accountId===snapshot.accountId){
            const elapsed=Math.max(0,Math.floor((now()-startedAt)/1000));
            onChange?.({status:'LOADING',tickOnly:true,result:slot.result,...waitingStage(elapsed,maxWaitSeconds)});
          }
        },tickMs);
        slot.timer.unref?.();
      }
      try{
        const response=await bounded(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary`,{method:'POST',body:{expectedVersion:snapshot.version,...(force?{refresh:true}:{}),...(supersede?{supersede:true}:{})},signal:controller.signal},maxWaitSeconds*1000);
        if(!isSameDayLive(slot,token,snapshot,controller))return false;
        if(!matches(response,snapshot))throw new Error('返回的行程、日期或版本不匹配，本次结果未展示。');
        stopSlotTimer(slot);
        const weatherChanged=capturedWeatherEpoch!==weatherEpoch;
        const result=weatherChanged?{...response,weather:null,weatherAdvice:'',weatherInvalidated:true}:stripExpiredWeather(response);
        slot.result=result;
        const ctx=getContext();
        const viewedNow=ctx && ctx.accountId===snapshot.accountId && ctx.tripId===snapshot.tripId && ctx.date===snapshot.date && ctx.version===snapshot.version;
        if(viewedNow){
          slot.visibleEpoch=ctx.loadEpoch;
          if(!result.weatherInvalidated)onWeather?.(result.weather || null);
          onChange?.({status:'READY',result,cached:!!result.cached});
        }else{
          slot.visibleEpoch=null;
        }
        return true;
      }catch(error){
        stopSlotTimer(slot);
        if(isSameDayLive(slot,token,snapshot,controller) && error.name!=='AbortError'){
          const details=failureDetails(error);
          slot.error=details;
          const ctx=getContext();
          if(ctx && ctx.date===snapshot.date && ctx.tripId===snapshot.tripId && ctx.accountId===snapshot.accountId){
            onWeather?.(null);
            onChange?.({status:'ERROR',result:slot.result,errorKind:details.kind,errorTitle:details.title,message:details.kind==='LOCAL'?details.message:`生成失败：${details.message}`});
          }
        }
        return false;
      }
      finally{
        if(slot.active?.token===token){
          stopSlotTimer(slot);
          slot.active=null;
          notifyDayStatus(snapshot.tripId,snapshot.date);
        }
      }
    },
    async refresh(){
      const slot=currentSlot();
      if(slot){
        abortSlot(slot,{clearResult:false,markCancelled:true});
      }
      return this.run({force:true});
    },
    async save(){
      const context=getContext();
      if(!context)return false;
      const slot=slots.get(dayKey(context));
      const visible=this.getResult();
      if(!slot || slot.active || !visible?.isProposal || !visible.proposalId)return false;
      if(proposalTimeExpired(visible)){
        onChange?.({status:'ERROR',operation:'SAVE',errorKind:'EXPIRED',errorTitle:'出发时间已过',result:visible,message:'该建议的出发时间已过，请先重新安排时间或重新生成；已生成攻略仍会保留。'});return false;
      }
      if(!matches(visible,context))return false;
      const snapshot={...context},proposalId=visible.proposalId,controller=new AbortController(),token=++sequence;
      slot.active={token,controller,kind:'save'};
      onChange?.({status:'SAVING',result:visible,message:'正在保存建议到今日正式行程…'});
      try{
        const result=await bounded(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/ai-itinerary/${encodeURIComponent(proposalId)}/apply`,{method:'POST',body:{expectedVersion:snapshot.version},signal:controller.signal},15000);
        if(slot.active?.token!==token || controller.signal.aborted || !isViewed(snapshot))return false;
        await onSaved?.(result);return true;
      }catch(error){if(slot.active?.token===token && !controller.signal.aborted && isViewed(snapshot) && error.name!=='AbortError')onChange?.({status:'ERROR',operation:'SAVE',...([0,502,503,504].includes(error.status)||error.code==='INVALID_RESPONSE'
        ?{errorKind:'UNCERTAIN',errorTitle:'保存结果待确认',message:'未收到保存回执，请先刷新行程确认，避免重复操作。'}
        :{errorKind:failureDetails(error).kind,errorTitle:'保存未完成',message:`保存失败：${failureMessage(error)}`}),result:visible});return false;}
      finally{if(slot.active?.token===token)slot.active=null;}
    },
  };
}
