import {renderLiveClock} from './live-clock.js?v=aligned-clock-20261116';
import {scheduleAt,scheduleStatus} from './schedule-clock.js?v=expired-stops-1';
import {photoForPlace,canFindPlacePhoto} from './place-media.js?v=place-area-photo-2';

export const $ = selector => document.querySelector(selector);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
export function heroCityHeading(city){
  const name=String(city ?? '').trim() || '目的地';
  const length=Array.from(name).length;
  return `<span class="destination-name${length>8?' destination-long':length>4?' destination-medium':''}">${escapeHTML(name)}</span>`;
}
export const time = value => value ? new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';
export const money = value => value == null ? '待核实' : `¥${(value / 100).toFixed(2).replace(/\.00$/, '')}`;
export const distance = value => value == null ? '待核实' : `${(value / 1000).toFixed(1)} km`;
export const statusName = status => ({PLANNED:'计划中',IN_PROGRESS:'进行中',COMPLETED:'已完成',SKIPPED:'已跳过'}[status] || status);
export const sourceName = source => ({LOCAL:'备用路线',MOCK:'演示数据',USER:'用户记录',AI:'AI建议',PROVIDER:'供应商数据',WEB_SEARCH:'实时天气查询',ESTIMATE:'估算',UNKNOWN:'来源未知'}[source] || '来源未知');
export function hasWeatherData(weather){
  if(!weather || weather.status==='UNAVAILABLE' || weather.queryState==='NOT_QUERIED')return false;
  return weather.conditionType==='FORECAST'?Number.isFinite(weather.lowC)&&Number.isFinite(weather.highC):Number.isFinite(weather.temperatureC);
}
export function safeWeatherSourceURL(value) {
  try{
    const url=new URL(value),host=url.hostname.toLowerCase();
    if(url.protocol!=='https:' || url.username || url.password || !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || /(?:^|\.)(localhost|local|internal|test|invalid)$/.test(host))return null;
    return url.href;
  }catch{return null;}
}
function weatherTimestamp(value){
  if(!value)return '未提供';
  try{return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));}catch{return '时间待核实';}
}
export function weatherView(conditions={},context={}) {
  const weather=conditions.weather || {},crowd=conditions.crowd || {},forecast=weather.conditionType==='FORECAST',observation=weather.conditionType==='OBSERVATION';
  const finite=value=>typeof value==='number' && Number.isFinite(value);
  const temperature=forecast?(finite(weather.lowC)&&finite(weather.highC)?`${weather.lowC}–${weather.highC}`:'—'):finite(weather.temperatureC)?weather.temperatureC:'—';
  const label=forecast?'温度预报':observation?'观测温度':weather.sourceType==='MOCK'?'演示温度':'室外温度';
  const mismatch=weather.appliesToItineraryDate===false || !!(weather.date && context.date && weather.date!==context.date);
  const reportedLabel=weather.reportedAtKind==='SEARCH_SOURCE_TIME'?'来源标注时间':'资料发布时间';
  const links=(weather.sources || []).map(source=>({title:source.title,url:safeWeatherSourceURL(source.url)})).filter(source=>source.url);
  const probability=weather.rainProbability;
  const hasRain=finite(probability) && probability>=0 && probability<=100;
  const rain=hasRain ? escapeHTML(probability)+'<small>%</small>' : '暂无数据';
  const description=escapeHTML(weather.description || '天气数据不可用');
  const crowdKnown=crowd.value!=null && crowd.value!=='';
  const weatherHTML=`<div class="wk"><div class="l">${label}</div><div class="v${forecast?' weather-range':''}">${escapeHTML(temperature)}<small>°C</small></div><div class="s">${forecast?'当日高低温范围，非此刻观测':sourceName(weather.sourceType)}</div></div>
    <div class="wk"><div class="l">${weather.rainSource?'最高降水概率':'降水概率'}</div><div class="v" ${hasRain?'':'style="font-size:16px"'}>${rain}</div><div class="s">${weather.rainSource?`<a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">${escapeHTML(weather.rainScope || '首个定位点附近')} · Open-Meteo</a>`:hasRain?description:'气象源未提供概率'}</div></div>
    <div class="wk"><div class="l">${crowdKnown?'客流':'天气状况'}</div><div class="v" style="font-size:17px;overflow-wrap:anywhere;line-height:1.35">${crowdKnown?escapeHTML(crowd.value):description}</div><div class="s">${crowdKnown?sourceName(crowd.sourceType):'暂无景区客流数据'}</div></div>`;
  const detailsHTML=`<p class="weather-identity"><b>${escapeHTML(weather.city || context.city || '城市待核实')}</b> · 天气日期 ${escapeHTML(weather.date || '未提供')} · ${forecast?'预报':observation?'观测':'类型未提供'}</p>${weather.sourceType==='WEB_SEARCH'?`<p>真实联网天气 · ${context.dataMode==='DEMO'?'当前行程为 DEMO 演示行程，天气不是 MOCK 数据。':'已获取实时天气资料。'}</p>`:''}${mismatch?`<p class="weather-date-notice">天气对应实际今天，所选行程日期不同（${escapeHTML(context.date || '未知')}）；不能作为该行程日期的天气实况。</p>`:''}<p>${reportedLabel}（北京时间）：${escapeHTML(weatherTimestamp(weather.reportedAt))}</p>${weather.notice?`<p>${escapeHTML(weather.notice)}</p>`:''}${observation && weather.observedAt?`<p>观测时间（北京时间）：${escapeHTML(weatherTimestamp(weather.observedAt))}</p>`:''}<p>查询时间（北京时间）：${escapeHTML(weatherTimestamp(weather.fetchedAt))}</p>${links.length?`<div class="weather-sources"><span>天气资料来源：</span>${links.map(source=>`<a href="${escapeHTML(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(source.title || '查看天气来源')}</a>`).join('')}</div>`:weather.sourceType==='WEB_SEARCH'?'<p>暂无可核验的 HTTPS 来源链接。</p>':''}${(conditions.warnings || []).filter(w=>!mismatch || w.code!=='WEATHER_DIFFERENT_DATE').map(w=>`<p>${escapeHTML(w.message || w)}</p>`).join('')}`;
  const available=hasWeatherData(weather);
  return {stamp:weather.queryState==='NOT_QUERIED'?'尚未查询':!available?'数据不可用':weather.status==='AVAILABLE'?(forecast?'天气预报':'天气观测'):weather.status || '数据不可用',weatherHTML:available?weatherHTML:'<p class="weather-unavailable">未查找到天气</p>',detailsHTML:available?detailsHTML:weather.notice?`<p>${escapeHTML(weather.notice)}</p>`:''};
}
export function heroFigures(summary,demo) {
  return {
    values:[distance(summary.walkMeters),summary.stopCount==null?'—':`${summary.stopCount} 站`,summary.slackMinutes==null?'待核实':`${summary.slackMinutes} min`],
    captions:[`步行上限 ${distance(summary.walkLimitMeters)}${summary.hasUnknownRoutes?' · 含未知路段':''}`,'按时间轴顺序游览','当日可调整时间'],
  };
}
export function planningWarnings(warnings=[]){
  return warnings.filter(warning=>!['MOCK_DATA','UNKNOWN_COST','BUDGET_EXCEEDED','PREPAID_STOP_REMOVED'].includes(warning.code));
}
export function planningWarningMessage(warning){
  return warning.code==='TERMINAL_ROUTE_UNKNOWN'?'行程起终点与访问地点之间的路线尚未提供，出发/返程时间须确认。':warning.message || String(warning);
}
function planningStopNote(stop){
  const note=(stop.notes || '').trim();
  if(note && note!=='MOCK 演示记录；付款、票务及营业时间均未经真实核验。')return note;
  const address=stop.place?.address || '';
  return /演示地点.*MOCK/.test(address)?'':address;
}
export function conditionTimestamp(weather) {
  if(weather.reportedAt) {
    const label=weather.sourceType==='MOCK'?'演示时间':weather.sourceType==='USER'?'用户报告':'资料发布时间';
    return `${label}：${weather.reportedAt}`;
  }
  if(weather.fetchedAt)return `${weather.sourceType==='MOCK'?'演示时间':'资料获取时间'}：${weather.fetchedAt}`;
  return '暂无可用的实时天气、客流或趋势数据。';
}
export function durationLabel(stop) {
  const planned=stop.durationMinutes==null?'计划停留待核实':`计划停留 ${stop.durationMinutes} min`;
  if(!stop.forecastEndAt || stop.forecastEndAt===stop.plannedEndAt)return planned;
  const forecastMinutes=Math.ceil((new Date(stop.forecastEndAt)-new Date(stop.actualStartAt || stop.plannedStartAt))/60000);
  return Number.isFinite(forecastMinutes) && forecastMinutes>=0?`${planned} · 预计总停留 ${forecastMinutes} min`:planned;
}
export function button(label, action, id = '', extra = '') {
  return `<button type="button" class="txt-btn" data-action="${escapeHTML(action)}" data-id="${escapeHTML(id)}" ${extra}>${escapeHTML(label)}</button>`;
}
export function notify(message) {
  $('#toastMsg').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => $('#toast').classList.remove('show'), 5000);
}
export function errorMessage(error) {
  const fields = error.fieldErrors;
  const details = fields ? (Array.isArray(fields) ? fields.map(x => x.message || JSON.stringify(x)).join('；') : Object.entries(fields).map(([k,v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`).join('；')) : '';
  return `${error.message}${details ? `；${details}` : ''}${error.status === 409 ? ' 请关闭此窗口，刷新行程后重新预览。' : ''}`;
}

export function renderShell(user, capabilities) {
  $('.who').innerHTML = user
    ? `<span class="avatar" aria-hidden="true">${escapeHTML((user.displayName || user.username).slice(0,1))}</span>${button(user.displayName || user.username,'account')}`
    : button('登录 / 注册','auth');
  $('.nav-note').innerHTML = `${button('切换 / 新建行程','trips')} ${button('切换日期','dates')} ${button('偏好设置','preferences')}`;
  $('.actions').innerHTML = '<button type="button" data-action="amap"><span>NAV</span><b>高德导航</b></button><button type="button" data-action="report"><span>SOS</span><b>报告突发</b></button>';
  document.querySelectorAll('.scene').forEach((el,i) => {
    el.dataset.action = 'scenario';
    el.dataset.scenario = ['DELAY','RAIN','QUEUE','REST'][i];
    el.removeAttribute('data-act'); el.removeAttribute('data-result');
  });
  $('.scenes .scene:nth-child(2) .d').textContent = '手动报告降雨并评估影响';
  $('.scenes .scene:nth-child(3) .d').textContent = '评估下一站排队 45 分钟';
  $('.scenes .scene:nth-child(3) b').textContent = '排队 45 分钟';
  $('.scenes .scene:nth-child(4) .d').textContent = '评估增加 25 分钟休息';
  $('#customInput').setAttribute('aria-label','用文字描述行程变更');
  $('.map-feet button').dataset.action = 'map';
  $('.map-feet button').textContent = '放大 / 路线';
  $('.map').setAttribute('aria-label','高德真实地图，按行程顺序标记地点');
  $('.map-feet .l').innerHTML = '<b>地点按 1、2、3 顺序标记</b><span>放大后可核对地点并规划路线</span>';
  $('.map').closest('.panel').querySelector('.stamp').textContent = '高德地图';
  $('.map').closest('.panel').querySelector('.t b').textContent = '行程地图';
  $('#simulate .lead-line').textContent = '预览规则推演结果；只有明确采纳后才会更改正式行程。';
  $('#simulate .stamp').textContent = capabilities.llm?.mode==='LLM_PARSE_WITH_RULE_PLANNER' ? '模型解析 · 规则排程' : '规则解析 · 规则排程';
  document.body.dataset.ready = 'true';
}

export function dayStripHTML(days = [], activeDate = null, {tripId = null, getDayAiStatus = null, showGenerateAll = false, readyProposalCount = 0} = {}) {
  const list = days || [];
  let doneCount = 0;
  let anyGenerating = false;
  let anyQueued = false;
  const pills = list.map((day, index) => {
    const active = day.date === activeDate;
    const shortDate = String(day.date || '').slice(5);
    const aiStatus = tripId && getDayAiStatus ? getDayAiStatus(tripId, day.date) : null;
    const hasStops = Boolean(day.stops && day.stops.length);
    if (hasStops || aiStatus === 'ready') doneCount += 1;
    if (aiStatus === 'generating') anyGenerating = true;
    if (aiStatus === 'queued') anyQueued = true;
    const classes = ['day-pill'];
    if (active) classes.push('is-active');
    if (aiStatus === 'generating') classes.push('is-generating');
    else if (aiStatus === 'queued') classes.push('is-queued');
    else if (aiStatus === 'ready') classes.push('has-proposal');
    const tag = aiStatus === 'generating'
      ? '<span class="day-pill-state">规划中</span>'
      : aiStatus === 'queued'
        ? '<span class="day-pill-state">排队中</span>'
        : aiStatus === 'ready'
          ? '<span class="day-pill-state">已生成</span>'
          : '';
    return `<button type="button" class="${classes.join(' ')}" data-action="switch-day" data-date="${escapeHTML(day.date)}"${active ? ' aria-current="date"' : ''}>Day ${index + 1}${shortDate ? ` · ${escapeHTML(shortDate)}` : ''}${tag}</button>`;
  }).join('');
  const emptyCount = list.filter(day => !(day.stops && day.stops.length)).length;
  const busyAll = anyGenerating || anyQueued;
  const editBtn = list.length
    ? `<button type="button" class="day-pill day-edit-date-btn" data-action="edit-date-range" title="修改行程起止日期">修改日期</button>`
    : '';
  const saveAllBtn = (showGenerateAll && readyProposalCount >= 2 && !busyAll)
    ? `<button type="button" class="btn-save-all-days" title="将已生成的多天 AI 路线一次性保存到正式行程" data-action="ai-save-all">一键保存全部 ${readyProposalCount} 天</button>`
    : '';
  const batchLabel = busyAll ? `规划中 (${doneCount}/${list.length})…` : '一键规划剩余行程';
  const batchBtn = (showGenerateAll && list.length >= 2 && emptyCount >= 1)
    ? `<button type="button" class="btn-generate-all" title="只为还没有安排的日期生成 AI 攻略，保留已有行程" data-action="ai-generate-all"${busyAll ? ' aria-busy="true"' : ''}>${batchLabel}</button>`
    : '';
  return pills + editBtn + saveAllBtn + batchBtn;
}

export function amapExternalNavURL(stop, city = '') {
  const name = String(stop?.place?.name || stop?.title || '').trim();
  const lon = Number(stop?.place?.lon), lat = Number(stop?.place?.lat);
  const hasCoords = stop?.sourceType !== 'MOCK' && stop?.place?.lon != null && stop?.place?.lat != null
    && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
  if (hasCoords) {
    return `https://uri.amap.com/marker?position=${lon},${lat}&name=${encodeURIComponent(name || '目的地')}`;
  }
  const keyword = [String(city || '').trim(), name].filter(Boolean).join(' ').trim() || '目的地';
  return `https://uri.amap.com/search?keyword=${encodeURIComponent(keyword)}`;
}

export function renderEmpty(message) {
  $('.live-flag').textContent = '未加载';
  renderLiveClock();
  $('.masthead-mid').textContent = message;
  $('.kicker').textContent = '个人行程看板';
  $('#today h1').textContent = '随行智旅';
  $('.cover-trip').textContent = '';
  $('.cover-details').textContent = '选择目的地，开始你的行程';
  $('.dek').textContent = message;
  document.querySelectorAll('.fig .v b').forEach(el => el.textContent = '—');
  document.querySelectorAll('.fig .v small,.fig .n').forEach(el => el.textContent = '');
  $('.now-name').textContent = '尚未选择行程';
  $('.now-sub').textContent = message; $('.now-top em').textContent = '北京时间';
  document.querySelector('[data-action="time-live"]')?.setAttribute('hidden','');
  const nextView=$('.now-next .v');
  nextView.textContent='—';nextView.hidden=false;delete nextView.dataset.nextStopKey;
  $('.next-stop-expired').hidden=true;$('.now-bar').replaceChildren();
  const dayStrip=$('#dayStrip');if(dayStrip){dayStrip.replaceChildren();dayStrip.hidden=true;}
  $('.ruler').replaceChildren();
  const timeline = $('.col-a');
  timeline.querySelectorAll('.row,.transit,.legend,.integration-timeline,.integration-warnings').forEach(el => el.remove());
  const blank = document.createElement('div'); blank.className = 'integration-timeline empty-state'; blank.textContent = message;
  timeline.append(blank);
  renderConditions({});
  $('#simResult').textContent = '选择行程后可预览调整。';
  $('.sec-tools').innerHTML = button('新建行程','create-trip');
}

export function renderDashboard(dashboard, user, tripDays = null, {getDayAiStatus = null, readyProposalCount = 0} = {}) {
  dashboard=scheduleAt(dashboard);
  const {trip,day,summary:s,current,next,stops,legs} = dashboard;
  const demo = trip.dataMode === 'DEMO';
  const temporal=dashboard.preview?.mode==='TIME_PREVIEW';
  $('.live-flag').textContent = temporal?'时间模拟':demo ? 'DEMO · 演示' : 'LIVE · 个人行程';
  renderLiveClock();
  $('.masthead-mid').innerHTML = `<span>${escapeHTML(trip.city)}</span><span>${escapeHTML(day.date)}</span>${demo?'<span>示例行程</span>':''}`;
  $('.kicker').textContent = `行程日报 · 第 ${day.dayNumber} 天 / 共 ${day.totalDays} 天`;
  $('#today h1').innerHTML = heroCityHeading(trip.city);
  $('.cover-trip').textContent = trip.title;
  $('.cover-details').textContent = `今日 ${stops.length} 站 · ${demo ? '演示行程 · MOCK' : '个人行程'}`;
  $('.dek').innerHTML = `<span>${time(day.startAt)} 出发</span><i></i><span>${time(day.endAt)} 结束</span><i></i><span>弹性余量 <b>${s.slackMinutes == null ? '待核实' : `${s.slackMinutes} min`}</b></span><span>${s.lockedCount ?? 0} 个锁定节点</span>`;
  const {values,captions} = heroFigures({...s,stopCount:stops.length},demo);
  document.querySelectorAll('.fig .v b').forEach((el,i) => el.textContent = values[i]);
  document.querySelectorAll('.fig .v small').forEach(el => el.textContent = '');
  document.querySelectorAll('.fig .n').forEach((el,i) => el.textContent = captions[i]);
  renderScheduleProgress(dashboard);
  const dayStrip=$('#dayStrip');
  if(dayStrip){
    const days=Array.isArray(tripDays) && tripDays.length?tripDays:(trip.days || []);
    dayStrip.innerHTML=dayStripHTML(days,day.date,{tripId:trip.id,getDayAiStatus,showGenerateAll:!temporal,readyProposalCount});
    dayStrip.hidden=!days.length;
  }
  const liveButton=document.querySelector('[data-action="time-live"]');if(liveButton)liveButton.hidden=!temporal;
  const timeline = $('.col-a');
  timeline.querySelectorAll('.row,.transit,.legend,.integration-timeline,.integration-warnings').forEach(el => el.remove());
  $('.sec-tools').innerHTML = temporal?button('设置模拟时间','time-settings')+button('返回实时','time-live'):button('AI攻略','ai-guide') + button('导入攻略','import-guide') + button('添加节点','add-stop') + button('查询交通','refresh-routes') + button('刷新','refresh') + button('导出 / 路书','export') + '<button type="button" class="txt-btn" id="openRevisionsBtn" data-action="revisions">历史版本</button>';
  const body = document.createElement('div'); body.className = 'integration-timeline';
  body.innerHTML = stops.length ? timelineCardsHTML(stops,legs,trip,{timePreview:temporal}) : '<p class="empty-state">这一天尚无节点，可添加第一站。</p>';
  timeline.append(body);
  const retainedWarnings=planningWarnings(dashboard.warnings);
  if (retainedWarnings.length) {
    const warnings = document.createElement('div'); warnings.className = 'integration-warnings';
    warnings.innerHTML = retainedWarnings.map(w => `<p>${escapeHTML(planningWarningMessage(w))}</p>`).join(''); timeline.append(warnings);
  }
  renderConditions(dashboard.conditions || {},{date:day.date,city:trip.city,dataMode:trip.dataMode,timePreview:temporal});
}

export function renderScheduleProgress(dashboard){
  const {day,current,next,stops}=dashboard;
  const temporal=dashboard.preview?.mode==='TIME_PREVIEW',reference=dashboard.clockReference;
  const phase=(dashboard.preview || reference)?.phase;
  const upcoming=reference?.mode==='UPCOMING';
  $('.now-top em').textContent=temporal?`${day.date} · 模拟`:upcoming?`${day.date} · 未来行程`:reference?.mode==='SELECTED_DAY'?`${day.date} · 同时刻参考`:reference?.mode==='PAST'?`${day.date} · 历史行程`:'北京时间 · 按计划';
  $('.now-name').textContent=upcoming?'尚未到出行日期':current?.title || ({EMPTY:'当天尚无安排',FINISHED:'当天时段已结束',BEFORE_START:next?`准备前往 · ${next.title}`:'尚未出发',BETWEEN_STOPS:next?`前往 · ${next.title}`:'行程间隙'}[phase] || '暂无进行中节点');
  $('.now-sub').textContent=upcoming?`计划日期 ${day.date}，可在时间设置中主动模拟预览。`:current?`按计划 · ${current.remainingMinutes==null?'结束时间待核实':`剩余约 ${current.remainingMinutes} 分钟`} · 预计 ${time(current.forecastEndAt || current.plannedEndAt)} 结束`:temporal?'按所选时间预览，不改变真实行程进度。':'按所示时间参考当天安排。';
  const nextView=$('.now-next .v'),nextKey=JSON.stringify([next?.id,next?.title,next?.plannedStartAt]);
  if(nextView.dataset.nextStopKey!==nextKey){nextView.innerHTML=nextStopHTML(next);nextView.dataset.nextStopKey=nextKey;}
  $('.now-bar').innerHTML=stops.map(stop=>`<i class="${['COMPLETED','IN_PROGRESS'].includes(stop.status)?'on':''}"></i>`).join('');
  const ruler=$('.ruler'),sequence=JSON.stringify(stops.map(stop=>stop.id));
  ruler.style.gridTemplateColumns=`repeat(${Math.max(1,stops.length)},minmax(100px,1fr))`;
  ruler.setAttribute('aria-label','按时间排列的节点概览');
  if(ruler.dataset.clockSequence!==sequence || ruler.children.length!==stops.length){
    ruler.innerHTML=stops.map(stop=>`<button type="button" class="stop" data-action="route-timeline-stop" data-id="${escapeHTML(stop.id)}"><span class="t"></span><span class="n"></span><span class="s"></span></button>`).join('');
    ruler.dataset.clockSequence=sequence;
  }
  stops.forEach((stop,index)=>{
    const node=ruler.children[index];node.className=`stop ${stopClass(stop)}`;
    node.querySelector('.t').textContent=time(stop.plannedStartAt);
    node.querySelector('.n').textContent=stop.title;
    node.querySelector('.s').textContent=scheduleStatus(stop) || statusName(stop.status);
  });
  const byId=new Map(stops.map(stop=>[stop.id,stop]));
  document.querySelectorAll('.integration-timeline .row[data-clock-stop]').forEach(row=>{
    const stop=byId.get(row.dataset.clockStop);if(!stop || !stop.clockAligned)return;
    for(const style of ['done','now','lock'])row.classList.toggle(style,stopClass(stop)===style);
    row.querySelector('.t em').textContent=scheduleStatus(stop);
    row.querySelector('.state b').textContent=scheduleStatus(stop);
    row.querySelectorAll('[data-visit-control]').forEach(control=>{control.hidden=stop.scheduleExpired;});
  });
}

export function nextStopHTML(next){
  if(next?.id==null)return '<b>暂无下一站</b>';
  return `<button type="button" class="next-stop-link" data-action="route-timeline-stop" data-id="${escapeHTML(next.id)}" aria-label="查看下一站：${escapeHTML(next.title)}，${time(next.plannedStartAt)}"><b>${escapeHTML(next.title)}</b><span>${time(next.plannedStartAt)} <i aria-hidden="true">↘</i></span></button>`;
}

function stopClass(stop) { return stop.status === 'COMPLETED' ? 'done' : stop.status === 'IN_PROGRESS' ? 'now' : stop.timeLocked || stop.mustKeep ? 'lock' : ''; }
export function timelineCardsHTML(stops,legs,trip,{preview=false,timePreview=false,advice=[]}={}){
  const rows=preview?stops.map(stop=>({...stop,status:'PLANNED',actualStartAt:null,actualEndAt:null,forecastEndAt:stop.plannedEndAt})):stops;
  return rows.map((stop,index)=>stopHTML(stop,index,rows,legs,trip,{preview,timePreview,advice:new Map(advice.map(item=>[item.stopId,item.advice])).get(stop.id)})).join('');
}
function stopHTML(stop,i,stops,legs,trip,{preview=false,timePreview=false,advice=''}={}) {
  const renderAdvice=preview && advice && stop.notes?.includes(advice)?'':advice;
  const recorded=stop.recordedStatus || stop.status;
  const immutable = ['COMPLETED','SKIPPED'].includes(recorded);
  const controls = [];
  const visitControl=stop.scheduleExpired?'data-visit-control hidden':'data-visit-control';
  if (recorded === 'IN_PROGRESS') controls.push(button(recorded===stop.status?'提前完成':'完成实际记录','complete',stop.id,visitControl),button('延后 30 分','delay',stop.id,visitControl));
  if (recorded === 'PLANNED' && !stops.some(s => (s.recordedStatus || s.status) === 'IN_PROGRESS')) controls.push(button('开始此项','start',stop.id,visitControl));
  if (!immutable && !stop.timeLocked && !stop.mustKeep) controls.push(button(recorded === 'IN_PROGRESS' ? recorded===stop.status?'结束当前项':'结束实际记录' : '跳过此项','skip',stop.id,visitControl));
  if (!immutable) controls.push(button('编辑','edit-stop',stop.id));
  if (recorded === 'PLANNED') {
    if (i > 0 && (stops[i-1].recordedStatus || stops[i-1].status) === 'PLANNED') controls.push(button('上移','move-up',stop.id));
    if (i < stops.length-1 && (stops[i+1].recordedStatus || stops[i+1].status) === 'PLANNED') controls.push(button('下移','move-down',stop.id));
  }
  if(preview || timePreview)controls.length=0;
  const scope=preview?'proposal':timePreview?'simulation':'itinerary';
  const title=stop.id==null?escapeHTML(stop.title):`<button type="button" class="stop-introduction-title" data-action="place-details" data-id="${escapeHTML(stop.id)}" data-place-scope="${scope}" aria-label="展开${escapeHTML(stop.title)}详情" aria-haspopup="dialog">${escapeHTML(stop.title)} <i aria-hidden="true">↗</i></button>`;
  const note=planningStopNote(stop);
  const linkable=!preview && stop.id!=null;
  const mapLink=linkable?`<button class="route-map-link" type="button" data-action="route-map-stop" data-id="${escapeHTML(stop.id)}" aria-label="在地图查看第 ${i+1} 站：${escapeHTML(stop.title)}">在地图查看 <i aria-hidden="true">↗</i></button>`:'';
  const photo=photoForPlace(stop,trip?.city);
  const details=stop.id==null?'':`<button type="button" class="place-details-button" data-action="place-details" data-id="${escapeHTML(stop.id)}" data-place-scope="${scope}" aria-label="查看${escapeHTML(stop.title)}的景点详情" aria-haspopup="dialog">景点详情 <span aria-hidden="true">→</span></button>`;
  const navLink=`<a class="place-nav-ext-link" href="${escapeHTML(amapExternalNavURL(stop,trip?.city))}" target="_blank" rel="noopener noreferrer" aria-label="在高德地图导航至${escapeHTML(stop.title)}">高德导航 <span aria-hidden="true">↗</span></a>`;
  const foodBtn=linkable?`<button type="button" class="place-food-button" data-action="nearby-food" data-id="${escapeHTML(stop.id)}" aria-label="查看${escapeHTML(stop.title)}附近美食">附近美食</button>`:'';
  const html = `<article class="row ${stopClass(stop)}" data-place-card${linkable?` data-route-stop="${escapeHTML(stop.id)}" tabindex="-1" aria-label="第 ${i+1} 站：${escapeHTML(stop.title)}"`:''}${stop.clockAligned?` data-clock-stop="${escapeHTML(stop.id)}"`:``}><div class="t">${time(stop.plannedStartAt)}<s>– ${time(stop.forecastEndAt || stop.plannedEndAt)}</s><em>${scheduleStatus(stop) || statusName(stop.status)}</em></div>
    ${placePhotoHTML(photo,{kind:stop.kind,lookupId:!preview && (photo?.imageId || canFindPlacePhoto(stop))?stop.id:null})}
    <div class="place-card-copy"><h3>${title} <span class="code">STOP ${String(i+1).padStart(2,'0')} · ${sourceName(stop.sourceType)}</span></h3>${note?`<p>${escapeHTML(note)}</p>`:''}<div class="facts"><span>${escapeHTML(durationLabel(stop))}</span>${preview?'<span>地点及开放时间待核实</span>':''}${stop.arrivalDeadline ? `<span>到达截止 <b>${time(stop.arrivalDeadline)}</b></span>` : ''}${stop.timeLocked || stop.mustKeep ? '<span>锁定节点</span>' : ''}${stop.actualEndAt ? `<span>实际结束 ${time(stop.actualEndAt)}</span>` : ''}</div><div data-ai-stop-id="${escapeHTML(stop.id)}">${renderAdvice?`<div class="ai-inline-advice"><span class="ai-advice-label">${stop.sourceType==='LOCAL'?'出行提示':'AI参观建议 · 非官方事实'}</span><p class="ai-plain-text">${escapeHTML(renderAdvice)}</p></div>`:''}</div><div class="place-card-links">${details}${mapLink}${navLink}${foodBtn}</div></div>
    <div class="state"><b>${scheduleStatus(stop) || statusName(stop.status)}</b></div>
    <div class="control">${controls.join('')}</div></article>`;
  const next = stops[i+1];
  if (!next) return html;
  const leg = legs.find(l => l.fromStopId === stop.id && l.toStopId === next.id);
  return html+travelRowHTML(stop,next,leg,{preview});
}

// Illustrations never enter the real photo cache or gallery.
function placeIllustration(kind){
  if(kind==='MEAL')return ['tea','餐饮示意图','Dim_sum.jpg','ProjectManhattan','3.0'];
  if(kind==='REST')return ['garden','休憩示意图','20260424 Longjing Village.jpg','Windmemories','4.0'];
  if(kind==='PERFORMANCE')return ['night','夜景示意图','Canton_Tower_at_night_Guangzhou_2024_dllu.jpg','Daniel Lu','4.0'];
  return ['lake','旅行示意图','West_Lake_Panorama_at_Dusk.jpg','Yinweichen','4.0'];
}

export function placePhotoHTML(photo,{kind,detail=false,lookupId=null,overlay=''}={}){
  const [scene,caption,file,author,license]=placeIllustration(kind);
  const illustration=`<span class="place-photo-empty" data-scene="${scene}"${photo?' hidden':''}><span class="scene-credit">${caption} · <a href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}" target="_blank" rel="noopener noreferrer">${author}</a> · <a href="https://creativecommons.org/licenses/by-sa/${license}/" target="_blank" rel="noopener noreferrer">CC BY-SA ${license}</a></span><span data-photo-label>暂无实景照片</span></span>`;
  const lookup=lookupId!=null?` data-photo-lookup="${escapeHTML(lookupId)}"${photo?` data-photo-existing="true" data-photo-image-id="${escapeHTML(photo.imageId)}"`:''}`:'';
  return `<figure class="place-photo${detail?' place-photo-detail':''}"${lookup}><div class="place-photo-frame">${photo?`<img data-place-photo src="${escapeHTML(photo.src)}" alt="${escapeHTML(photo.label)}" loading="${detail?'eager':'lazy'}" decoding="async">`:''}${illustration}${overlay}</div>${photo?`<figcaption><a href="${escapeHTML(photo.sourceUrl)}" target="_blank" rel="noopener noreferrer">${detail?escapeHTML(photo.label)+' · ':photo.caption?escapeHTML(photo.caption)+' · ':''}${escapeHTML(photo.author)}</a> · <a href="${escapeHTML(photo.licenseUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(photo.license)}</a></figcaption>`:''}</figure>`;
}

export function travelRowHTML(stop,next,leg,{preview=false}={}){
  const known=Number.isFinite(leg?.durationMinutes) && leg.durationMinutes>=0;
  const buffer=Number.isFinite(leg?.bufferMinutes)?leg.bufferMinutes:known?0:30;
  const departure=stop.actualEndAt || stop.forecastEndAt || stop.plannedEndAt;
  const start=Date.parse(departure),arrival=known && Number.isFinite(start)?new Date(start+leg.durationMinutes*60000).toISOString():null;
  const gap=arrival && next.plannedStartAt?Math.ceil((Date.parse(arrival)+buffer*60000-Date.parse(next.plannedStartAt))/60000):0;
  const duration=known?`预计 ${leg.durationMinutes} 分钟${buffer?` · 缓冲 ${buffer} 分钟`:''}`:`未查到交通时长 · 暂按 ${buffer} 分钟预留`;
  const clocks=arrival?`${time(departure)} 出发 → ${time(arrival)} 到达`:'';
  const detail=[leg?.distanceMeters!=null?distance(leg.distanceMeters):'',clocks,known?leg?.sourceType==='MOCK'?'示例时长':leg?.endpointSource==='NAME_MATCH'?'高德预估 · 地点名称匹配':'高德路线预估':'',gap>0?`衔接不足 ${gap} 分钟`:''].filter(Boolean).join(' · ');
  return `<div class="transit" data-travel-from="${escapeHTML(stop.id)}" data-travel-to="${escapeHTML(next.id)}"><div class="mode">${{WALK:'步行',TRANSIT:'公共交通',DRIVE:'驾车'}[leg?.mode] || '交通'}${preview?'（建议）':''}</div><div class="line"><span class="arrow">→</span><span class="travel-destinations">${escapeHTML(stop.title)} 至 ${escapeHTML(next.title)}</span><span class="dots"></span><span class="d"><b class="travel-duration">${escapeHTML(duration)}</b>${detail?`<small class="travel-clock${gap>0?' travel-conflict':''}">${escapeHTML(detail)}</small>`:''}</span></div></div>`;
}

export function renderTravelTimes(dashboard){
  const stops=dashboard.stops || [],legs=dashboard.legs || [];
  document.querySelectorAll('[data-travel-from][data-travel-to]').forEach(element=>{
    const from=stops.find(stop=>stop.id===element.dataset.travelFrom),to=stops.find(stop=>stop.id===element.dataset.travelTo);
    if(!from || !to)return;
    const leg=legs.find(leg=>leg.fromStopId===from.id && leg.toStopId===to.id);
    element.outerHTML=travelRowHTML(from,to,leg);
  });
}

export function renderConditions(conditions,context={}) {
  const view=weatherView(conditions,context);
  $('#conditions .stamp').textContent=view.stamp;
  $('#conditions .weather').innerHTML=view.weatherHTML;
  const detailsBlock=view.detailsHTML?`<details class="conditions-meta-details"><summary>天气来源与观测时间</summary>${view.detailsHTML}</details>`:'';
  $('#conditions .spark').innerHTML=`${context.timePreview?'<p class="time-weather-basis">所选日期的天气资料；日预报不代表该时刻的逐小时实况。</p>':''}${detailsBlock}<div class="weather-query-actions">${context.timePreview?button('重新查询模拟日期天气','time-weather'):button('查询实时天气','weather-search')+button('AI天气分析','ai-weather')}</div><p data-weather-query-status role="status" aria-live="polite"></p><div class="ai-weather-entry"><div data-ai-weather></div></div>`;
}
