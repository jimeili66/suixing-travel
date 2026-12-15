import {escapeHTML as e,time,statusName,sourceName,hasWeatherData} from './render.js';

export const guideKey=context=>context?JSON.stringify([context.accountId,context.tripId,context.date,context.version,context.loadEpoch]):null;
const matches=(guide,context)=>!!guide && !!context && guide.tripId===context.tripId && guide.date===context.date && guide.baseVersion===context.version;
export function stripExpiredWeather(result,now=Date.now()){
  const weather=result?.weather;
  if(!weather || weather.sourceType==='MOCK' || (weather.sourceType!=='WEB_SEARCH' && !weather.fetchedAt))return result;
  const fetchedAt=[weather.fetchedAt,result.generatedAt,result.savedAt].filter(Boolean).map(value=>Date.parse(value)).find(Number.isFinite);
  if(fetchedAt===undefined || now-fetchedAt<=10*60*1000)return result;
  return {...result,weather:null,weatherAdvice:'',weatherInvalidated:true};
}
export function createGuideStore(limit=8) {
  let current=null,epoch=0,weatherEpoch=0;const cache=new Map();
  return {
    setContext(context){if(guideKey(current)!==guideKey(context)){current=context?{...context}:null;++epoch;}},
    capture(){return {key:guideKey(current),epoch,weatherEpoch,context:current?{...current}:null};},
    isCurrent(token){return token.epoch===epoch && token.key===guideKey(current) && token.key!==null;},
    get(context=current){
      if(!context)return null;
      const key=guideKey(context),result=cache.get(key);
      if(!result)return null;
      const fresh=stripExpiredWeather(result);if(fresh!==result)cache.set(key,fresh);return fresh;
    },
    dropCache(){++weatherEpoch;for(const [key,value] of cache)if(hasWeatherData(value.weather))cache.delete(key);},
    accept(token,guide){
      if(!this.isCurrent(token) || !matches(guide,token.context))return false;
      const accepted=token.weatherEpoch===weatherEpoch?guide:{...guide,weather:null,weatherAdvice:'',weatherInvalidated:true};
      cache.delete(token.key);cache.set(token.key,accepted);while(cache.size>limit)cache.delete(cache.keys().next().value);return true;
    },
    clear(){cache.clear();current=null;++epoch;++weatherEpoch;},
  };
}
function safeTime(value){try{return time(value);}catch{return '时间待核实';}}
function arrivalFacts(stop){
  if(!stop.arrivalDeadline)return '';
  const facts=[`到达截止 ${safeTime(stop.arrivalDeadline)}`];
  if(Number.isFinite(stop.arrivalBufferMinutes) && stop.arrivalBufferMinutes>=0)facts.push(`到达缓冲 ${stop.arrivalBufferMinutes} 分钟`);
  return facts.join(' · ');
}
function weatherBasis(guide) {
  const weather=guide.weather || {},forecast=weather.conditionType==='FORECAST';
  const hasWebWeather=weather.sourceType==='WEB_SEARCH' && weather.status==='AVAILABLE' && (forecast?Number.isFinite(weather.lowC)&&Number.isFinite(weather.highC):Number.isFinite(weather.temperatureC));
  if(hasWebWeather){
    const mismatch=weather.appliesToItineraryDate===false || !!(weather.date && guide.date && weather.date!==guide.date);
    return `${guide.dataMode==='DEMO'?'当前行程为 DEMO；':''}天气为真实联网查询资料（${weather.city || '城市待核实'} · ${weather.date || '日期待核实'} · ${forecast?'预报高低温，不是此刻观测':'天气观测'}）。${mismatch?'天气对应实际今天，所选行程日期不同，不能作为行程当天实况。':''}AI仅解读已有资料，不是官方天气通知。`;
  }
  const demo=guide.dataMode==='DEMO' || guide.weather?.sourceType==='MOCK';
  if(!guide.weather || guide.weather.temperatureC==null || ['UNKNOWN','UNAVAILABLE'].includes(guide.weather.sourceType))return `${demo?'DEMO 演示行程 · ':''}天气资料未知；AI建议不能补充或替代真实天气观测。`;
  if(demo)return 'DEMO 演示天气资料，不代表现场实况。';
  return `依据已有天气资料（${sourceName(guide.weather.sourceType)}），AI解读不等于气象预报或官方通知。`;
}
export function weatherAdviceHTML(guide) {
  if(!guide)return '';
  if(!hasWeatherData(guide.weather))return '<section class="ai-weather-advice"><p class="weather-unavailable">未查找到天气</p></section>';
  return `<section class="ai-weather-advice"><div class="ai-advice-label">AI建议 · DeepSeek</div><p class="ai-weather-basis">${e(weatherBasis(guide))}</p><p class="ai-plain-text">${e(guide.weatherAdvice || '暂未生成天气建议。')}</p><p class="ai-advice-meta">生成于 ${e(guide.generatedAt)} · 基于 v${e(guide.baseVersion)}</p></section>`;
}
export function guideHTML(guide) {
  return `<div class="ai-guide-result">${guide.cached?'<p class="ai-guide-notice">已保存的攻略 · 读取保存内容，不消耗AI生成。</p>':''}<p class="ai-guide-disclaimer">AI生成建议，仅供参考；不是官方事实，不会自动修改正式行程。</p><p class="ai-advice-meta">${e(guide.provider)} · ${e(guide.model)} · ${e(guide.generatedAt)} · ${e(guide.date)} / v${e(guide.baseVersion)}${guide.dataMode==='DEMO'?' · DEMO':''}</p>${guide.notice?`<p class="ai-guide-notice">${e(guide.notice)}</p>`:''}<section><h3>今日总体攻略</h3><p class="ai-plain-text">${e(guide.summary || '暂无总体建议。')}</p></section><section><h3>天气与现场建议</h3>${weatherAdviceHTML(guide)}</section><section><h3>逐站建议</h3><div class="ai-guide-stops">${(guide.timeline || []).map(stop=>`<article><div class="ai-stop-time">${safeTime(stop.plannedStartAt)}–${safeTime(stop.forecastEndAt || stop.plannedEndAt)} · ${e(statusName(stop.status || 'PLANNED'))}${stop.timeLocked || stop.mustKeep?' · 锁定':''}</div><h4>${e(stop.title)}</h4>${arrivalFacts(stop)?`<p class="ai-guide-notice"><b>服务器行程事实 · 北京时间</b><br>${e(arrivalFacts(stop))}</p>`:''}<p class="ai-plain-text">${e(stop.advice || '暂无建议。')}</p></article>`).join('') || '<p>此日期没有节点。</p>'}</div></section>${guide.tips?.length?`<section><h3>实用提醒</h3><ul>${guide.tips.map(tip=>`<li>${e(tip)}</li>`).join('')}</ul></section>`:''}${guide.warnings?.length?`<section class="ai-guide-notice"><h3>请留意</h3><ul>${guide.warnings.map(warning=>`<li>${e(warning)}</li>`).join('')}</ul></section>`:''}</div>`;
}
export function guideToText(guide) {
  return [`DeepSeek AI攻略 · ${guide.date} · v${guide.baseVersion}`,`模型：${guide.model} · 生成于 ${guide.generatedAt}`,'AI生成建议，仅供参考；不是官方事实，不会自动修改正式行程。',guide.notice || '',guide.summary || '',hasWeatherData(guide.weather)?weatherBasis(guide):'未查找到天气',hasWeatherData(guide.weather)?guide.weatherAdvice || '':'',...(guide.timeline || []).map(stop=>`${safeTime(stop.plannedStartAt)}–${safeTime(stop.forecastEndAt || stop.plannedEndAt)} ${stop.title}\n${arrivalFacts(stop)?`服务器行程事实 · 北京时间：${arrivalFacts(stop)}\n`:''}${stop.advice || ''}`),...(guide.tips || []).map(tip=>`提醒：${tip}`),...(guide.warnings || []).map(warning=>`注意：${warning}`)].filter(Boolean).join('\n\n');
}
export function renderGuideWeather(root,guide){
  const weather=root.querySelector('[data-ai-weather]');if(weather)weather.innerHTML=weatherAdviceHTML(guide);
}
export function renderGuideAnnotations(root,guide) {
  renderGuideWeather(root,guide);
  const advice=new Map((guide?.timeline || []).map(stop=>[stop.stopId,stop.advice]));
  for(const slot of root.querySelectorAll('[data-ai-stop-id]')){
    const text=advice.get(slot.dataset.aiStopId);
    slot.innerHTML=text?`<div class="ai-inline-advice"><span class="ai-advice-label">AI参观建议 · 非官方事实</span><p class="ai-plain-text">${e(text)}</p></div>`:'';
  }
}
const configurationHTML=capability=>`<div class="ai-guide-notice"><b>DeepSeek 暂未配置</b><p>${e(capability?.reason || '当前没有可用的 DeepSeek 生成服务。')}</p><p>请在本地项目文件 <code>.env</code> 中填写 <code>DEEPSEEK_API_KEY</code>，保存后点击“重新检查配置”。密钥只留在本地后端，无需粘贴到聊天或网页。</p><p>DeepSeek 联网查询天气，无需另申请高德天气 Key；未知天气不会补成实况数据。</p></div>`;
function failureText(error){
  if(error.code==='DEEPSEEK_AUTH_FAILED')return 'DeepSeek 认证失败：请在本地 .env 更换有效的 DEEPSEEK_API_KEY，保存后重新检查配置并重试。';
  if(error.status===409)return '行程版本已变化，请关闭窗口并刷新行程后重新生成。';
  if(error.status===429)return '生成请求较频繁，请稍等一分钟后重试。';
  if(error.status===401)return '登录已失效，请重新登录后生成。';
  if(error.status===404)return '此行程或日期不可访问，请重新选择行程。';
  if(error.code==='DEEPSEEK_NOT_CONFIGURED')return 'DeepSeek 尚未配置，请在本地 .env 填写 DEEPSEEK_API_KEY 后重新检查配置。';
  if(error.code==='DEEPSEEK_TIMEOUT' || error.status===504)return `生成超时：${error.message || '等待超过总时限，原有行程未变化，请稍后重试。'}`;
  if(error.code==='DEEPSEEK_INVALID_RESPONSE' || error.code==='AI_ITINERARY_INVALID')return `输出不完整：${error.message || 'AI 返回内容不完整或格式异常，请重新生成。'}`;
  return `生成失败：${error.message || '暂时无法连接生成服务，请稍后重试。'}`;
}

/** One dialog owns one abortable request. Publishing also checks the captured trip/date/version epoch. */
export function mountAIGuide(element,{context,store,capability,request,onResult,onCapabilities,onWeatherFailure,autoGenerate=false,clipboard=globalThis.navigator?.clipboard}={}) {
  const lifetime=new AbortController();let requestController=null,disposed=false,busy=false,guide=store.get(context);
  const content=element.querySelector('.dialog-content');
  content.innerHTML=`<p class="ai-guide-intro">DeepSeek 根据这一天的既有行程和天气资料生成文字攻略。生成会使用模型服务；关闭窗口会取消等待。正式时间轴和锁定节点保持原样；天气卡会更新有来源的联网资料。</p><div data-guide-config>${capability?.available?'':configurationHTML(capability)}</div><div class="ai-guide-actions"><button type="button" class="primary-btn" data-guide-generate ${!capability?.available?'disabled':''}>${guide?'重新生成（再次请求模型）':'生成今日攻略'}</button><button type="button" data-guide-recheck>重新检查配置</button><button type="button" data-guide-copy ${!guide?'disabled':''}>复制攻略</button></div><p data-guide-status role="status" aria-live="polite">${guide?'正在展示此日期和版本的内存缓存；再次打开不会重复生成。':capability?.available?'点击生成后获取 AI攻略和天气建议。':'请先完成本地配置。'}</p><div data-guide-error class="dialog-error" role="alert" hidden></div><div data-guide-result>${guide?guideHTML(guide):''}</div><label class="ai-copy-fallback" data-guide-copy-label hidden>可选择并复制以下文本<textarea data-guide-copytext readonly rows="12">${guide?e(guideToText(guide)):''}</textarea></label>`;
  const q=selector=>content.querySelector(selector);
  function status(message){if(!disposed)q('[data-guide-status]').textContent=message;}
  function error(message){if(disposed)return;const box=q('[data-guide-error]');box.textContent=message;box.hidden=false;}
  function setBusy(value){busy=value;content.setAttribute('aria-busy',String(value));q('[data-guide-generate]').disabled=value || !capability?.available;q('[data-guide-recheck]').disabled=value;q('[data-guide-copy]').disabled=value || !guide;}
  function publish(token,result){
    if(disposed || !store.accept(token,result))return false;
    guide=store.get(context);q('[data-guide-result]').innerHTML=guideHTML(guide);q('[data-guide-copytext]').value=guideToText(guide);q('[data-guide-generate]').textContent='重新生成（再次请求模型）';onResult?.(guide);return true;
  }
  async function restore(){
    const token=store.capture();if(token.key!==guideKey(context))return;
    const controller=new AbortController();requestController=controller;setBusy(true);status('正在读取已保存的攻略，不消耗AI生成…');
    let missing=false;
    try{
      const saved=await request(`/trips/${encodeURIComponent(context.tripId)}/days/${encodeURIComponent(context.date)}/ai-guide?expectedVersion=${encodeURIComponent(context.version)}`,{method:'GET',signal:controller.signal});
      if(disposed || controller.signal.aborted || !store.isCurrent(token))return;
      if(saved?.status==='AVAILABLE'){
        if(publish(token,{...saved.result,cached:true}))status('正在展示已保存的攻略，读取保存内容不消耗AI生成。');
        else error('保存的攻略与当前行程、日期或版本不符，请刷新后重试。');
      }else if(saved?.status==='NOT_GENERATED'){
        missing=true;status(capability?.available?'尚无保存的攻略，可生成今日攻略。':'尚无保存的攻略，请先完成本地配置。');
      }else error('读取保存的攻略失败，请稍后重新打开。');
    }catch(reason){if(!disposed && !controller.signal.aborted && store.isCurrent(token)){error(`读取保存的攻略失败：${reason.message || '请稍后重新打开。'}`);status('未能读取保存内容，可重新打开或手动生成。');}}
    finally{if(requestController===controller)requestController=null;if(!disposed)setBusy(false);}
    if(missing && !disposed && store.isCurrent(token) && autoGenerate && capability?.available)void generate();
  }
  async function generate(){
    if(disposed || busy || !capability?.available)return;
    const token=store.capture();if(token.key!==guideKey(context))return error('行程已切换，请关闭此窗口后重新打开攻略。');
    requestController=new AbortController();q('[data-guide-error]').hidden=true;setBusy(true);status('DeepSeek 正在查询天气并生成攻略，联网搜索可能需要较长时间，请稍候…');
    try{
      const result=await request(`/trips/${encodeURIComponent(context.tripId)}/days/${encodeURIComponent(context.date)}/ai-guide`,{method:'POST',body:{expectedVersion:context.version,...(guide?{refresh:true}:{})},signal:requestController.signal});
      if(disposed || requestController.signal.aborted)return;
      if(!publish(token,result)){error('行程、日期或版本已变化，本次结果已丢弃。请刷新后重新生成。');status('未采用过期生成结果。');return;}
      status(guide.cached?'正在展示已保存的攻略，读取保存内容不消耗AI生成。':'攻略已生成。天气和逐站建议已展示，正式行程没有更改。');
    }catch(reason){if(disposed || reason.name==='AbortError' || !store.isCurrent(token))return;onWeatherFailure?.();if(guide && onWeatherFailure){guide={...guide,weather:null,weatherAdvice:'',weatherInvalidated:true};q('[data-guide-result]').innerHTML=guideHTML(guide);q('[data-guide-copytext]').value=guideToText(guide);}error(failureText(reason));q('[data-guide-generate]').textContent=guide?'重新生成（再次请求模型）':'重试生成';if(reason.code==='DEEPSEEK_NOT_CONFIGURED'){capability={available:false,reason:'DeepSeek 尚未配置。'};q('[data-guide-config]').innerHTML=configurationHTML(capability);}status(guide?'本次生成未完成，仍展示上次缓存。':'本次生成未完成，可重试。');}
    finally{if(!disposed)setBusy(false);requestController=null;}
  }
  content.addEventListener('click',event=>{
    const target=event.target.closest('button');if(!target || target.disabled || disposed || busy)return;
    if(target.hasAttribute('data-guide-generate'))generate();
    if(target.hasAttribute('data-guide-recheck')){(async()=>{setBusy(true);q('[data-guide-error]').hidden=true;try{const capabilities=await request('/capabilities',{signal:lifetime.signal});if(disposed)return;capability=capabilities.aiGuide || {available:false};onCapabilities?.(capabilities);q('[data-guide-config]').innerHTML=capability.available?'':configurationHTML(capability);status(capability.available?'DeepSeek 配置已就绪，请点击生成。':'配置仍未就绪，请检查本地 .env。');}catch(reason){if(!disposed && reason.name!=='AbortError')error(`检查配置失败：${reason.message}`);}finally{if(!disposed)setBusy(false);}})();}
    if(target.hasAttribute('data-guide-copy') && guide){(async()=>{try{if(!clipboard?.writeText)throw new Error('clipboard unavailable');await clipboard.writeText(guideToText(guide));status('攻略已复制。');}catch{if(disposed)return;q('[data-guide-copy-label]').hidden=false;q('[data-guide-copytext]').focus?.();q('[data-guide-copytext]').select?.();status('浏览器未允许直接复制，可选择下方文本手动复制。');}})();}
  },{signal:lifetime.signal});
  if(!guide)void restore();
  return ()=>{if(disposed)return;disposed=true;lifetime.abort();requestController?.abort();};
}
