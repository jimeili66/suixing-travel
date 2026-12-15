import {mountTripExport} from './trip-export.js?v=2';
import {api,setCsrfToken} from './api.js';
import {buildStopChanges,planningPreferenceChanges,acknowledgedPlanWarnings,summarizeCandidateWarnings,planningFormNotes} from './planning-inputs.js?v=sim-confirm-1';
import {mountTripMap} from './maps.js?v=inline-map-20261116';
import {createInlineMap} from './inline-map.js?v=expired-stops-1';
import {createGuideStore,guideKey,mountAIGuide,renderGuideWeather} from './ai-guide.js?v=ai-wait-1';
import {createAITimeline,timelineResultHTML,timelineStatusHTML,itineraryToText,proposalTimeExpired} from './ai-timeline.js?v=ai-compact-1';
import {createWeatherSearch} from './weather-search.js';
import {createTravelTimes,needsTravelTimes} from './travel-times.js?v=audit-20261118';
import {createHeroImage,renderHeroImage,heroDestination} from './hero-image.js?v=ios26-hero-1';
import {mountPlaceIntroduction} from './place-introduction.js?v=route-links-1';
import {photoForPlace,placeSearchLinks,canFindPlacePhoto} from './place-media.js?v=place-area-photo-2';
import {mountPlacePhotoLookup,loadedPlacePhoto} from './place-photo-lookup.js?v=cached-photo-recheck-1';
import {expandPlacePhoto} from './place-detail-motion.js?v=place-expand-1';
import {mountCoverGallery} from './cover-gallery.js?v=place-area-photo-2';
import {$,escapeHTML as e,time,distance,planningWarnings,planningWarningMessage,button,notify,errorMessage,renderShell,renderEmpty,renderDashboard,renderScheduleProgress,renderConditions,statusName,timelineCardsHTML,hasWeatherData,renderTravelTimes,placePhotoHTML} from './render.js?v=dashboard-audit-fixes-1';
import {startLiveClock,renderLiveClock,setClockPreview} from './live-clock.js?v=aligned-clock-20261116';
import {scheduleAt} from './schedule-clock.js?v=expired-stops-1';
import {createTimePreview,previewTime} from './time-preview.js?v=time-preview-20261116';
import {scheduleWindow,renderScheduleWindow} from './schedule-window.js?v=expired-stops-1';
import {futureTimeStatus,futureDefaults,shiftDate,beijingTime} from './future-schedule.js?v=future-time-20261117';
import {mountDatePickers} from './date-picker.js?v=ios26-cal-1';

const state = {user:null,capabilities:{},trips:[],trip:null,date:null,dashboard:null,simulation:null,loadId:0,heroContext:null,timePreview:null,tripLoading:false};
const coverGallery=mountCoverGallery($('#today'));
mountPlacePhotoLookup({request:api,context:()=>state.user && state.trip && !state.tripLoading
  ? {accountId:state.user.id,tripId:state.trip.id,version:state.trip.version}:null,
  onPhoto:(photo,context,id)=>{
    for(const dashboard of [state.dashboard,state.timePreview?.dashboard]){
      if(dashboard?.trip.id!==context.tripId || dashboard.trip.version!==context.version)continue;
      const stop=dashboard.stops.find(item=>String(item.id)===id);
      if(stop)stop.photo=photo;
    }
    coverGallery.addPhoto(photo,context,id);
  }});
function renderDay(dashboard){renderDashboard(dashboard,state.user);coverGallery.update(dashboard,state.user?.id);}
const guideStore=createGuideStore();let guideDialogActive=false;
let introductionDialogActive=false;
const guideContext=()=>state.user && state.trip && state.date?{accountId:state.user.id,tripId:state.trip.id,date:state.date,version:state.trip.version,loadEpoch:state.loadId}:null;
const timelineController=createAITimeline({getContext:()=>state.user && state.trip && state.date?{...guideContext(),accountId:state.user.id,loadEpoch:state.loadId}:null,request:api,onChange:renderAITimelineState,onWeather:weather=>applyWeatherConditions({weather}),onSaved:async()=>{try{await refresh();notify('AI建议已保存到今日正式行程。');}catch(error){notify(`行程已保存，但页面刷新失败：${error.message}。请点击刷新。`);}}});
function weatherAnnotation(guide){return guide && !hasWeatherData(state.dashboard?.conditions?.weather)?{...guide,weather:null,weatherAdvice:''}:guide;}
function renderAITimelineState(update){
  const body=$('.integration-timeline');if(!body || !state.dashboard)return;
  if(update.tickOnly && update.status==='LOADING'){
    const panel=body.querySelector('[data-ai-loading-status="true"]');
    if(panel){
      const stageNode=panel.querySelector('[data-ai-stage]');
      const elapsedNode=panel.querySelector('[data-ai-elapsed]');
      const hintNode=panel.querySelector('[data-ai-wait-hint]');
      const barNode=panel.querySelector('[data-ai-progressbar]');
      const fillNode=panel.querySelector('[data-ai-progress]');
      if(stageNode && update.message)stageNode.textContent=update.message;
      if(elapsedNode && update.elapsedText)elapsedNode.textContent=update.elapsedText;
      if(hintNode && update.hint)hintNode.textContent=update.hint;
      if(barNode && Number.isFinite(update.elapsedSeconds))barNode.setAttribute('aria-valuenow',String(update.elapsedSeconds));
      if(fillNode && Number.isFinite(update.percent))fillNode.style.width=`${update.percent}%`;
      return;
    }
  }
  const activeEl=document.activeElement;
  const focusInFlow=!!(activeEl && (activeEl.matches?.('[data-action="ai-guide"],[data-action="ai-itinerary-regenerate"],[data-action="ai-itinerary-original"],[data-action="ai-itinerary-save"]') || body.contains(activeEl)));
  const busy=['LOADING','SAVING'].includes(update.status);
  const clockView=scheduleAt(state.dashboard);
  const result=update.result && !update.result.isProposal?{...update.result,stops:clockView.stops,legs:clockView.legs}:update.result;
  body.setAttribute('aria-busy',String(busy));
  body.innerHTML=timelineStatusHTML(update)+(result?timelineResultHTML(result,{trip:state.trip,canSave:owner(),pending:busy}):clockView.stops.length?timelineCardsHTML(clockView.stops,clockView.legs,state.trip):'<p class="empty-state">这一天尚无节点。点击“AI攻略”生成一天的行程建议，或手动添加节点。</p>');
  document.querySelectorAll('[data-action="ai-guide"]').forEach(button=>{button.disabled=busy;button.textContent=busy?'正在生成攻略…':'AI攻略';});
  renderGuideWeather(document,weatherAnnotation(update.result || guideStore.get()));
  if(update.status==='LOADING' && (focusInFlow || document.activeElement===document.body)){
    const cancelBtn=body.querySelector('[data-action="ai-itinerary-original"]');
    cancelBtn?.focus({preventScroll:true});
  }else if(update.status==='ERROR' && (focusInFlow || document.activeElement===document.body)){
    body.querySelector('[data-ai-status-panel]')?.focus({preventScroll:true});
  }
}
function returnOriginalTimeline(){
  timelineController.invalidate();
  document.querySelectorAll('[data-action="ai-guide"]').forEach(button=>{delete button.dataset.pending;button.removeAttribute('aria-busy');});
  renderAITimelineState({status:'IDLE',result:null});
  document.querySelector('[data-action="ai-guide"]')?.focus({preventScroll:true});
}
async function copyAITimeline(){
  const result=timelineController.getResult();if(!result)return;
  const text=itineraryToText(weatherAnnotation(result));
  try{await navigator.clipboard.writeText(text);notify('AI攻略已复制。');}
  catch{const body=$('.integration-timeline');body.querySelector('[data-ai-copy]')?.remove();const field=document.createElement('textarea');field.dataset.aiCopy='true';field.rows=12;field.readOnly=true;field.value=text;field.setAttribute('aria-label','可选择并复制的AI攻略');body.prepend(field);field.focus();field.select();notify('可选择时间轴上方文本手动复制。');}
}
function renderWeatherQueryState(update){
  const status=$('[data-weather-query-status]');if(status){status.textContent=update.message;status.classList.toggle('weather-query-error',!!update.error);}
  document.querySelectorAll('[data-action="weather-search"]').forEach(button=>{button.disabled=update.pending;button.textContent=update.pending?'正在查询天气…':'查询实时天气';});
}
const weatherSearch=createWeatherSearch({getContext:()=>state.trip && state.date?{...guideContext(),loadEpoch:state.loadId}:null,request:api,onResult:conditions=>applyWeatherConditions(conditions),onState:renderWeatherQueryState});
const heroImage=createHeroImage({getContext:()=>state.heroContext,request:api,onChange:update=>renderHeroImage($('#today'),update),storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value),removeItem:key=>localStorage.removeItem(key)}});
const inlineMap=createInlineMap({root:$('#tripMapPanel'),request:api});
const travelTimes=createTravelTimes({
  getContext:()=>{
    const shown=state.timePreview?.dashboard || state.dashboard;
    return state.user && state.trip && shown && !state.tripLoading && state.timePreview?.status!=='LOADING'?
      {accountId:state.user.id,tripId:state.trip.id,date:shown.day.date,version:state.trip.version,loadEpoch:state.loadId,scope:state.timePreview?.at || 'LIVE'}:null;
  },request:api,
  onResult:result=>{
    const shown=state.timePreview?.dashboard || state.dashboard;
    if(!shown)return;
    shown.legs=result.legs;renderTravelTimes(scheduleAt(shown));
  },
});
function loadInlineMap(dashboard=state.timePreview?.dashboard || state.dashboard){
  if(!state.user || !state.trip || !dashboard)return;
  const view=scheduleAt(dashboard);
  void inlineMap.load({accountId:state.user.id,trip:state.trip,day:{...view.day,stops:view.stops,legs:view.legs}});
  if(needsTravelTimes(view.stops,view.legs))
    void travelTimes.run();
}
function invalidateHeroImage(){state.heroContext=null;heroImage.invalidate();coverGallery.reset();inlineMap.invalidate();travelTimes.invalidate();$('#scheduleExpiredNotice')?.remove();}
function displayedDashboard(){return state.timePreview?.dashboard || state.dashboard;}
function routeStopIsVisible(id){
  if(!state.user || state.tripLoading || state.timePreview?.status==='LOADING')return false;
  return displayedDashboard()?.stops?.some(stop=>String(stop.id)===id);
}
function revealRouteTarget(target){
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
function revealTimelineStop(id){
  if(!routeStopIsVisible(id))return;
  const card=[...document.querySelectorAll('.integration-timeline [data-route-stop]')].find(row=>row.dataset.routeStop===id);
  if(!card)return notify('当前时间轴没有这站，请查看原行程。');
  document.querySelector('.integration-timeline [data-route-selected]')?.removeAttribute('data-route-selected');
  card.setAttribute('data-route-selected','');
  revealRouteTarget(card);
}
async function revealMapStop(id){
  if(!routeStopIsVisible(id))return;
  const panel=$('#tripMapPanel'),context=displayedDashboard();
  revealRouteTarget(panel);
  const result=await inlineMap.focusStop(id);
  if(displayedDashboard()!==context || !routeStopIsVisible(id))return;
  if(result==='unlocated')notify('这站还没有定位，可刷新地图或在完整地图中核对。');
  if(result==='unavailable')notify('地图暂不可用，仍可在时间轴查看这站。');
}
function updateScheduleWindow(now=Date.now()){
  if(!state.user || !state.trip){$('#scheduleExpiredNotice')?.remove();return;}
  if(state.tripLoading)return;
  renderScheduleWindow(displayedDashboard(),{now});
}
function requireValidTime(){
  if(!requireTrip())return false;
  if(!scheduleWindow(displayedDashboard()).expired)return true;
  updateScheduleWindow();timeSettingsDialog({expired:true});return false;
}
const timePreview=createTimePreview({
  getContext:()=>state.user && state.trip && !state.tripLoading?{accountId:state.user.id,tripId:state.trip.id,version:state.trip.version,loadEpoch:state.loadId}:null,
  request:api,onChange:update=>{
    const previous=state.timePreview;
    const displayAt=update.status==='AVAILABLE'?update.dashboard?.preview?.at:previous?.displayAt || null;
    state.timePreview=update.status==='IDLE'?null:{...update,displayAt};
    setClockPreview(state.timePreview?.displayAt || null);renderLiveClock();
    if(update.status==='IDLE'){
      $('#timePreviewNotice')?.remove();
      if(previous && state.dashboard && state.user){renderDay(state.dashboard);loadInlineMap(state.dashboard);updateScheduleWindow();}
      return;
    }
    if(update.status==='LOADING'){
      inlineMap.cancelFocus();
      travelTimes.invalidate();
      weatherSearch.invalidate();timelineController.invalidate();guideStore.dropCache();
    }
    if(update.dashboard){renderDay(update.dashboard);loadInlineMap(update.dashboard);updateScheduleWindow();}
    let notice=$('#timePreviewNotice');
    if(!notice){notice=document.createElement('div');notice.id='timePreviewNotice';notice.className='time-preview-notice';notice.setAttribute('role','status');$('#today').append(notice);}
    const stamp=String(update.at).slice(0,16).replace('T',' ');
    notice.innerHTML=`<span><b>时间模拟 · ${e(stamp)}</b> ${update.status==='LOADING'?'正在加载该时刻行程…':update.status==='ERROR'?e(update.message):'按计划时间预览 · 不更改真实进度'}</span>${button('重新设置','time-settings')}${button('返回实时','time-live')}`;
    if(update.dashboard){
      const status=$('[data-weather-query-status]');
      if(status)status.textContent=update.weatherPending?'正在查询所选日期的天气…':update.weatherError?'未查找到天气，可点击重新查询。':'';
      document.querySelectorAll('[data-action="time-weather"]').forEach(button=>button.disabled=!!update.weatherPending);
    }
  },
});
function timeSettingsDialog({expired=false,mode='schedule'}={}){
  if(mode==='preview')return previewTimeDialog({expired});
  if(!requireTrip())return;
  if(state.tripLoading)return notify('正在加载行程，请加载完成后再设置出行时间。');
  const initial=futureDefaults(state.trip),tripId=state.trip.id,version=state.trip.version,loadEpoch=state.loadId,accountId=state.user.id,
    selectedDayIndex=state.trip.days.findIndex(day=>day.date===state.date);
  dialog('设置未来出行时间',`<div class="time-mode-tabs"><b>正式出行日期</b><button type="button" data-preview-mode>仅模拟旧行程</button></div><p>自由选择未来日期，不限于旧行程中的日期。保存为新的出行计划，原行程记录会保留。</p><form>${field('出发日期','startDate',initial.date,'date',`required min="${initial.today}"`)}<div class="future-time-fields">${field('每日出发时间（北京时间）','departureTime',initial.time,'time','required step="60"')}${field('每日结束时间（北京时间）','dailyEndTime',initial.endTime,'time','required step="60"')}</div><div class="future-time-check" data-future-status role="status" aria-live="polite"></div><p class="form-note" data-future-range></p><p class="form-note">保留地点、顺序和交通预估；实际游玩记录不复制。开放时间及天气按新日期重新核实。</p><div class="dialog-actions"><button type="submit" class="primary-btn" ${editable()?'':'disabled'}>保存为新的出行计划</button><button type="button" data-close>取消</button></div></form>`,element=>{
    const form=element.querySelector('form'),date=form.elements.startDate,departure=form.elements.departureTime,finish=form.elements.dailyEndTime,
      status=element.querySelector('[data-future-status]'),range=element.querySelector('[data-future-range]'),submit=form.querySelector('[type="submit"]');
    const update=()=>{
      const result=futureTimeStatus(date.value,departure.value),validWindow=finish.value>departure.value;
      const text=`当前北京时间：${result.currentLabel}\n${result.message}${!validWindow?' 每日结束时间须晚于出发时间。':''}`;
      if(status.textContent!==text)status.textContent=text;
      status.classList.toggle('future-time-invalid',!result.future || !validWindow);
      if(!element.dataset.pending)submit.disabled=!result.future || !validWindow || !editable();
      try{range.textContent=`行程共 ${state.trip.days.length} 天：${date.value} 至 ${shiftDate(date.value,state.trip.days.length-1)}。`;}catch{range.textContent='';}
    };
    form.addEventListener('input',update);form.addEventListener('change',update);update();
    const timer=setInterval(update,1000);
    element.querySelector('[data-preview-mode]').addEventListener('click',()=>timeSettingsDialog({mode:'preview'}));
    formSubmit(element,async data=>{
      const result=futureTimeStatus(data.get('startDate'),data.get('departureTime'));
      if(!result.future)throw new Error(result.message);
      if(state.trip?.id!==tripId || state.trip.version!==version || state.loadId!==loadEpoch || state.user?.id!==accountId)throw new Error('行程已变化，请关闭窗口后重新设置。');
      const response=await api(`/trips/${enc(tripId)}/reschedule`,{method:'POST',body:{expectedVersion:version,departureAt:result.at,dailyEndTime:data.get('dailyEndTime')}});
      if(!response.verifiedFuture || !response.trip?.id)throw new Error('服务尚未确认未来时间，请刷新后重试。');
      if(state.user?.id!==accountId || state.loadId!==loadEpoch)return;
      timePreview.reset();closeDialog();await loadTrips(response.trip.id,response.trip.days[Math.max(0,selectedDayIndex)]?.date);
      notify(`已确认未来出发时间：${beijingTime(response.futureStartAt)}，新的出行计划已保存。`);
    });
    return ()=>clearInterval(timer);
  });
}
function previewTimeDialog({expired=false}={}){
  if(!requireTrip())return;
  if(state.tripLoading)return notify('正在加载行程，请加载完成后再设置模拟时间。');
  const chosen=state.timePreview?.at,shown=displayedDashboard();
  const initialTime=expired?time(shown.day.startAt):chosen?chosen.slice(11,16):new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
  const initialDate=expired?shown.day.date:chosen?chosen.slice(0,10):state.date;
  dialog('仅模拟旧行程',`<div class="time-mode-tabs"><button type="button" data-schedule-mode>设置未来出行日期</button><b>仅模拟旧行程</b></div>${expired?'<p class="expired-dialog-message">当前参考时间已超过行程预设结束时间，请先选择行程时段内的日期和时间。</p>':''}<p>此处仅回顾旧行程的指定时刻，不会将正式出行日期改到未来。</p><form>${select('模拟日期','date',state.trip.days.map(day=>[day.date,day.date]),initialDate)}${field('模拟时间（北京时间）','time',initialTime,'time','required step="60"')}<p class="form-note">天气按所选日期查询；没有可核实资料时显示“未查找到天气”。</p><div class="dialog-actions"><button type="submit" class="primary-btn">${expired?'设置并查看行程':'预览这个时间'}</button><button type="button" data-return-live>返回实时</button></div></form>`,el=>{
    el.querySelector('[data-schedule-mode]').addEventListener('click',()=>timeSettingsDialog());
    formSubmit(el,async data=>{
      if(state.tripLoading)throw new Error('行程仍在加载，请稍后再试。');
      const at=previewTime(data.get('date'),data.get('time')),day=state.trip.days.find(day=>day.date===data.get('date'));
      if(expired && (!day || Date.parse(at)<Date.parse(day.startAt) || Date.parse(at)>=Date.parse(day.endAt)))throw new Error('请选择该日预设开始至结束之间的时间。');
      closeDialog();void timePreview.run(at);
    });
    el.querySelector('[data-return-live]').addEventListener('click',()=>{closeDialog();timePreview.reset();});
  });
}
function applyWeatherConditions(conditions){
  if(!state.dashboard || !conditions)return;
  const previous=state.dashboard.conditions || {},incoming=conditions.weather,existing=previous.weather;
  if(incoming?.sourceType==='WEB_SEARCH' && existing?.sourceType==='WEB_SEARCH' && incoming.date===existing.date && incoming.city===existing.city && incoming.fetchedAt && existing.fetchedAt && new Date(incoming.fetchedAt)<new Date(existing.fetchedAt))return;
  state.dashboard.conditions={...previous,...conditions};
  if(!hasWeatherData(state.dashboard.conditions.weather)){guideStore.dropCache();timelineController.clearWeather();}
  renderConditions(state.dashboard.conditions,{date:state.date,city:state.trip.city,dataMode:state.trip.dataMode});
  renderGuideWeather(document,weatherAnnotation(timelineController.getResult() || guideStore.get()));
  if(weatherSearch.isPending())renderWeatherQueryState({pending:true,message:'正在联网查询实际今天天气，请稍候…'});
}
const enc = encodeURIComponent;
const path = () => `/trips/${enc(state.trip.id)}`;
const expected = () => ({expectedVersion:state.trip.version});
const stopById = id => state.dashboard.stops.find(stop => stop.id === id);
const owner = () => !state.trip?.role || state.trip.role === 'OWNER';
const editable = () => !state.trip?.role || ['OWNER','EDITOR'].includes(state.trip.role);
let lastFocus;
let dialogDisposer=null;
function disposeDialog(){const dispose=dialogDisposer;dialogDisposer=null;dispose?.();}

function dialog(title,content,bind) {
  disposeDialog();
  let element = $('#appDialog');
  if (!element) {
    element = document.createElement('dialog'); element.id = 'appDialog';
    element.setAttribute('aria-labelledby','dialogTitle');
    document.body.append(element);
    element.addEventListener('close', () => {if(!element.open){disposeDialog();lastFocus?.focus?.();}});
    element.addEventListener('cancel',disposeDialog);
    element.addEventListener('click', event => {if(event.target.closest('[data-close]')){disposeDialog();element.close();}});
  }
  if (!element.open) lastFocus = document.activeElement;
  element.classList.remove('map-dialog','place-detail-dialog');
  element.innerHTML = `<div class="dialog-head"><h2 id="dialogTitle">${e(title)}</h2><button type="button" class="dialog-close" data-close aria-label="关闭窗口">×</button></div><div class="dialog-error" role="alert" hidden></div><div class="dialog-content">${content}</div>`;
  if (!element.open) element.showModal();
  const cleanup=bind?.(element);
  const cleanupPickers=mountDatePickers(element);
  dialogDisposer=()=>{cleanup?.();cleanupPickers?.();};
  requestAnimationFrame(() => element.querySelector('[autofocus],input,select,textarea,button')?.focus());
  return element;
}
function closeDialog() {disposeDialog();$('#appDialog')?.close();}
function showError(error, element = $('#appDialog')) {
  const message = errorMessage(error);
  const target = element?.open && element.querySelector('.dialog-error');
  if (target) { target.textContent = message; target.hidden = false; target.scrollIntoView({block:'nearest'}); }
  else notify(message);
  if (error.status === 401) {timePreview.reset();if(introductionDialogActive)closeDialog();invalidateHeroImage();++state.loadId;state.user=null;setCsrfToken('');weatherSearch.invalidate();timelineController.invalidate({clearCache:true});guideStore.clear();renderGuideWeather(document,null);renderShell(null,state.capabilities);}
}
async function pending(element,task) {
  if (element.dataset.pending) return;
  element.dataset.pending='true';
  const controls = [...element.querySelectorAll('button,input,select,textarea')];
  const disabled = controls.map(control => control.disabled);
  controls.forEach(control => control.disabled=true);
  element.setAttribute('aria-busy','true');
  try { return await task(); }
  catch(error) {showError(error,element.closest('dialog') || $('#appDialog'));}
  finally {controls.forEach((control,i) => control.disabled=disabled[i]);element.removeAttribute('aria-busy');delete element.dataset.pending;}
}
function formSubmit(element,task) {
  const form=element.querySelector('form');
  form.addEventListener('submit', event => {event.preventDefault();if(!form.reportValidity())return; const data=new FormData(form); pending(form,()=>task(data,form));});
}
function field(label,name,value='',type='text',attrs='') {
  return `<label>${e(label)}<input name="${e(name)}" type="${type}" value="${e(value)}" ${attrs}></label>`;
}
function select(label,name,values,current) {
  return `<label>${e(label)}<select name="${e(name)}">${values.map(([value,text])=>`<option value="${e(value)}" ${value===current?'selected':''}>${e(text)}</option>`).join('')}</select></label>`;
}
function requireTrip() {if(state.trip)return true;state.user?tripsDialog():authDialog();return false;}
function dateForTrip(trip) {
  const today = trip.demoNow ? new Intl.DateTimeFormat('en-CA',{timeZone:trip.timezone || 'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(trip.demoNow)) : new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  return trip.days.find(day=>day.date===today)?.date || trip.days[0]?.date || trip.startDate;
}
async function loadTrip(id,date) {
  timePreview.reset();
  invalidateHeroImage();
  weatherSearch.invalidate();
  timelineController.invalidate();if(state.dashboard)renderAITimelineState({status:'IDLE',result:null});
  if(guideDialogActive || introductionDialogActive)closeDialog();
  guideStore.setContext(null);renderGuideWeather(document,null);
  const loadId=++state.loadId,accountId=state.user?.id;
  state.tripLoading=true;
  let trip,dashboard,chosenDate;
  try{
  trip=await api(`/trips/${enc(id)}`);
  chosenDate=date || (state.trip?.id===id && trip.days.some(day=>day.date===state.date) ? state.date : dateForTrip(trip));
  dashboard=await api(`/trips/${enc(id)}/days/${enc(chosenDate)}/dashboard`);
  }finally{if(loadId===state.loadId)state.tripLoading=false;}
  if(loadId!==state.loadId || accountId!==state.user?.id)return;
  const nextGuideContext={accountId,tripId:trip.id,date:chosenDate,version:dashboard.trip.version,loadEpoch:loadId};
  if(guideDialogActive && guideKey(guideContext())!==guideKey(nextGuideContext))closeDialog();
  state.trip={...trip,...dashboard.trip,days:trip.days};state.date=chosenDate;state.dashboard=dashboard;state.simulation=null;
  guideStore.setContext(guideContext());
  renderDay(dashboard);
  updateScheduleWindow();
  loadInlineMap(dashboard);
  void timelineController.restore();
  renderGuideWeather(document,weatherAnnotation(guideStore.get()));
  $('#simResult').textContent='尚未预览调整。预览不会修改正式行程。';
  document.querySelectorAll('.scene').forEach(el=>el.classList.remove('active'));
  try {localStorage.setItem('suixing:lastTrip',id);}catch{}
  if(state.user){state.heroContext={accountId:state.user.id,tripId:state.trip.id,city:state.trip.city,...heroDestination(dashboard),version:state.trip.version,loadEpoch:loadId};void heroImage.load();}
}
async function refresh() {await loadTrip(state.trip.id,state.date);}
async function refreshRoutesDialog() {
  if(!requireTrip())return;
  if(!editable())return travelTimes.run({force:true});
  notify('正在查询相邻地点的交通时间…');
  await api(`${path()}/days/${enc(state.date)}/refresh-routes`,{method:'POST',body:expected()});
  await refresh();notify('交通时间已更新，原有参观时间保持不变。');
}
function clearActiveTrip(message){
  timePreview.reset();invalidateHeroImage();++state.loadId;
  state.trip=null;state.dashboard=null;state.date=null;state.simulation=null;state.tripLoading=false;
  weatherSearch.invalidate();timelineController.invalidate({clearCache:true});guideStore.setContext(null);
  try{localStorage.removeItem('suixing:lastTrip');}catch{}
  renderEmpty(message);
}
async function loadTrips(preferred,preferredDate) {
  state.trips=await api('/trips');
  if(!state.trips.length){clearActiveTrip('还没有行程，点击“新建行程”开始。');return;}
  let saved;try {saved=localStorage.getItem('suixing:lastTrip');}catch{}
  const id=state.trips.find(trip=>trip.id===(preferred || saved))?.id || state.trips[0].id;
  await loadTrip(id,preferredDate);
}
async function authenticated(user) {
  timePreview.reset();
  if(introductionDialogActive)closeDialog();
  invalidateHeroImage();++state.loadId;
  weatherSearch.invalidate();
  timelineController.invalidate({clearCache:true});
  guideStore.clear();
  state.user=user;setCsrfToken(user.csrfToken);
  if(!user.csrfToken){state.user=await api('/auth/me');setCsrfToken(state.user.csrfToken);}
  renderShell(state.user,state.capabilities);closeDialog();
  await loadTrips();
}

function authDialog(mode='login') {
  const register=mode==='register';
  dialog(register?'创建账户':'登录随行智旅',`<p>登录后管理自己的行程，安排每天的出行。</p><form>${field('用户名','username','','text','required autocomplete="username" minlength="3" maxlength="64"')}${register?field('显示姓名','displayName','','text','required maxlength="80" autocomplete="nickname"'):''}${field('密码','password','','password',`required minlength="8" maxlength="128" autocomplete="${register?'new-password':'current-password'}"`)}<div class="dialog-actions"><button type="submit" class="primary-btn">${register?'注册并登录':'登录'}</button><button type="button" data-auth-mode="${register?'login':'register'}" ${state.capabilities.registrationEnabled===false && !register?'disabled':''}>${register?'已有账户':'注册账户'}</button></div></form><div class="demo-entry"><p>也可以先体验一份示例行程。</p><button type="button" data-demo="owner" ${state.capabilities.demoEnabled===false?'disabled':''}>进入演示（行程所有者）</button><button type="button" data-demo="other" ${state.capabilities.demoEnabled===false?'disabled':''}>进入独立演示（其他账户）</button></div>`,el=>{
    formSubmit(el,async data=>authenticated(await api(`/auth/${register?'register':'login'}`,{method:'POST',body:Object.fromEntries(data)})));
    el.querySelector('[data-auth-mode]').addEventListener('click',event=>authDialog(event.currentTarget.dataset.authMode));
    el.querySelectorAll('[data-demo]').forEach(btn=>btn.addEventListener('click',()=>pending(el,async()=>authenticated(await api('/auth/demo',{method:'POST',body:{persona:btn.dataset.demo}})))));
  });
}
function accountDialog() {
  const adminLink=state.user.isAdmin?'<a class="txt-btn" href="/admin/users">账号管理</a>':'';
  dialog('当前账户',`<p>${e(state.user.displayName || state.user.username)}（${e(state.user.username)}）</p><p>行程按账户私有保存。</p><div class="dialog-actions">${adminLink}<button type="button" class="danger-btn" id="logoutBtn">退出登录</button></div>`,el=>el.querySelector('#logoutBtn').addEventListener('click',()=>pending(el,async()=>{
    timePreview.reset();invalidateHeroImage();++state.loadId;
    await api('/auth/logout',{method:'POST'});setCsrfToken('');state.user=null;state.trip=null;state.dashboard=null;state.simulation=null;weatherSearch.invalidate();timelineController.invalidate({clearCache:true});guideStore.clear();++state.loadId;
    closeDialog();renderShell(null,state.capabilities);renderEmpty('请登录、注册或明确选择进入演示。');authDialog();
  })));
}
async function tripsDialog() {
  if(!state.user)return authDialog();
  const trips=await api('/trips');state.trips=trips;
  const roleLabel={OWNER:'所有者',EDITOR:'可编辑',VIEWER:'可查看'};
  dialog('我的行程',`<div class="trip-list">${trips.length?trips.map(trip=>`<div class="trip-manage-row"><button type="button" class="trip-choice" data-trip="${e(trip.id)}"${trip.id===state.trip?.id?' aria-current="true"':''}><b>${e(trip.title)}</b><span>${tripDateLabel(trip)}</span><span>${trip.dataMode==='DEMO'?'示例行程':'个人行程'} · ${e(roleLabel[trip.role] || '可查看')}${trip.id===state.trip?.id?' · 当前行程':''}</span></button>${trip.role==='OWNER'?`<button type="button" class="trip-remove" data-delete-trip="${e(trip.id)}" aria-label="删除 ${e(trip.title)} · ${tripDateLabel(trip)}">删除</button>`:''}</div>`).join(''):'<p>暂无行程。</p>'}</div><div class="dialog-actions"><button type="button" class="primary-btn" id="createTripBtn">新建行程</button><button type="button" data-action="trip-trash">回收站</button></div>`,el=>{
    el.querySelectorAll('[data-trip]').forEach(btn=>btn.addEventListener('click',()=>pending(el,async()=>{await loadTrip(btn.dataset.trip);closeDialog();})));
    el.querySelectorAll('[data-delete-trip]').forEach(btn=>btn.addEventListener('click',()=>confirmTripDelete(trips.find(trip=>trip.id===btn.dataset.deleteTrip))));
    el.querySelector('#createTripBtn').addEventListener('click',createTripDialog);
  });
}
function tripDateLabel(trip){
  return `${e(trip.city)} · ${e(trip.startDate)}${trip.startDate===trip.endDate?'':` 至 ${e(trip.endDate)}`}`;
}
function confirmTripDelete(trip){
  if(!trip || trip.role!=='OWNER')return;
  dialog('删除行程',`<p><strong>${e(trip.title)}</strong><br>${tripDateLabel(trip)}</p><p>删除后，这份行程会从列表移到回收站，可随时恢复。同行成员在恢复前也无法打开它。</p><div class="dialog-actions"><button type="button" data-action="trips">取消</button><button type="button" class="trip-remove" data-confirm-trip-delete>移到回收站</button></div>`,el=>{
    el.querySelector('[data-confirm-trip-delete]').addEventListener('click',()=>pending(el,async()=>{
      await api(`/trips/${enc(trip.id)}`,{method:'DELETE',body:{expectedVersion:trip.version}});
      if(state.trip?.id===trip.id){
        clearActiveTrip('当前行程已移到回收站。请选择其他行程，或新建一份。');
        await loadTrips().catch(()=>{});
      }
      notify('行程已移到回收站。');
      if(el.open)await tripsDialog();
    }));
  });
}
async function tripTrashDialog(){
  if(!state.user)return authDialog();
  const deleted=await api('/trips?deleted=true');
  dialog('行程回收站',`<p>恢复后，行程会重新出现在「我的行程」。</p><div class="trip-list">${deleted.length?deleted.map(trip=>`<div class="trip-manage-row"><div class="trip-trash-item"><b>${e(trip.title)}</b><span>${tripDateLabel(trip)}</span></div><button type="button" data-restore-trip="${e(trip.id)}" aria-label="恢复 ${e(trip.title)} · ${tripDateLabel(trip)}">恢复</button></div>`).join(''):'<p>回收站为空。</p>'}</div><button type="button" data-action="trips">返回我的行程</button>`,el=>{
    el.querySelectorAll('[data-restore-trip]').forEach(btn=>btn.addEventListener('click',()=>pending(el,async()=>{
      const trip=deleted.find(item=>item.id===btn.dataset.restoreTrip);
      if(!trip)return;
      await api(`/trips/${enc(trip.id)}/restore`,{method:'POST',body:{expectedVersion:trip.version}});
      if(!state.trip)await loadTrips(trip.id).catch(()=>{});
      notify('行程已恢复。');
      if(el.open)await tripTrashDialog();
    })));
  });
}
function createTripDialog() {
  if(!state.user)return authDialog();
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  dialog('新建行程',`<form>${field('行程名称','title','','text','required maxlength="120"')}${field('城市','city','','text','required maxlength="80"')}${field('城市行政代码（可选）','adcode','','text','maxlength="12"')}${select('出行身份','contextMode',[['LOCAL','本地出行'],['VISITOR','外地游客']],'VISITOR')}${field('开始日期','startDate',today,'date','required')}${field('结束日期（最多 14 天）','endDate',today,'date','required')}<button type="submit" class="primary-btn">创建行程</button></form>`,el=>formSubmit(el,async data=>{
    const body=Object.fromEntries(data);if(!body.adcode)delete body.adcode;
    const trip=await api('/trips',{method:'POST',body});await loadTrip(trip.id);closeDialog();notify('行程已创建，可添加今日节点。');
  }));
}
function datesDialog() {
  if(!requireTrip())return;
  dialog('选择日期',`<div class="date-list">${state.trip.days.map(day=>`<button type="button" data-date="${e(day.date)}" ${day.date===state.date?'aria-current="date"':''}>${e(day.date)}${day.date===state.date?' · 当前':''}</button>`).join('')}</div>`,el=>el.querySelectorAll('[data-date]').forEach(btn=>btn.addEventListener('click',()=>pending(el,async()=>{await loadTrip(state.trip.id,btn.dataset.date);closeDialog();}))));
}
function preferencesDialog() {
  if(!requireTrip())return;
  const p=state.trip.preferences;
  dialog('行程偏好',`<p>设置用于后续推演；保存偏好不会自动改排当前时间轴。</p><form>${field('每日步行上限（米）','maxWalkMeters',p.maxWalkMeters,'number','required min="0" max="100000" step="1"')}${select('节奏','pace',[['RELAXED','舒缓'],['NORMAL','正常'],['COMPACT','紧凑']],p.pace)}<fieldset><legend>可用交通</legend>${[['WALK','步行'],['TRANSIT','公共交通'],['DRIVE','驾车']].map(([v,l])=>`<label class="check"><input type="checkbox" name="modes" value="${v}" ${p.travelModes.includes(v)?'checked':''}>${l}</label>`).join('')}</fieldset>${field('休息时长（分钟）','restMinutes',p.restMinutes,'number','required min="0" max="240" step="1"')}${field('到达缓冲（分钟）','arrivalBufferMinutes',p.arrivalBufferMinutes,'number','required min="0" max="240" step="1"')}<label class="check"><input type="checkbox" name="saveDefaults">同时保存为我的个人默认偏好</label><button type="submit" class="primary-btn" ${!editable()?'disabled':''}>保存偏好</button></form>`,el=>formSubmit(el,async data=>{
    const body={...expected(),...planningPreferenceChanges(data)};
    await api(`${path()}/preferences`,{method:'PATCH',body});
    const saveDefaults=data.get('saveDefaults');
    await refresh();
    if(saveDefaults){const {expectedVersion,...defaults}=body;await api('/preferences',{method:'PATCH',body:defaults});}
    closeDialog();notify('偏好已保存。');
  }));
}

function localTime(value){return value?`${new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value))}T${time(value)}`:'';}
function stopDialog(id) {
  if(!requireTrip())return;
  const stop=id?stopById(id):null;
  if(stop && ['COMPLETED','SKIPPED'].includes(stop.status))return notify('已完成和已跳过的历史记录不能改写。');
  const start=stop?localTime(stop.plannedStartAt):`${state.date}T09:00`;
  const end=stop?localTime(stop.plannedEndAt):`${state.date}T10:00`;
  dialog(stop?'编辑节点':'添加节点',`<form>${field('名称','title',stop?.title || '','','required maxlength="160"')}${select('类型','kind',[['ATTRACTION','景点'],['MEAL','用餐'],['REST','休息'],['PERFORMANCE','演出'],['CUSTOM','自定义']],stop?.kind || 'ATTRACTION')}${field('计划开始（北京时间）','start',start,'datetime-local','required')}${field('计划结束（北京时间）','end',end,'datetime-local','required')}${field('最短停留（分钟）','minDurationMinutes',stop?.minDurationMinutes || 15,'number','required min="1" max="1440"')}${field('地点名称','placeName',stop?.place?.name || '','','maxlength="160"')}${field('地址','address',stop?.place?.address || '','','maxlength="500"')}${field('纬度（可选）','lat',stop?.place?.lat ?? '','number','min="-90" max="90" step="any"')}${field('经度（可选）','lon',stop?.place?.lon ?? '','number','min="-180" max="180" step="any"')}${select('坐标系统','coordSystem',[['GCJ02','GCJ02（高德）'],['WGS84','WGS84']],stop?.place?.coordSystem || 'GCJ02')}${select('室内属性','indoor',[['','未知'],['true','室内'],['false','室外']],stop?.place?.indoor==null?'':String(stop.place.indoor))}${field('到达截止（可选）','deadline',localTime(stop?.arrivalDeadline),'datetime-local')}<label class="check"><input type="checkbox" name="mustKeep" ${stop?.mustKeep?'checked':''}>必须保留</label><label class="check"><input type="checkbox" name="timeLocked" ${stop?.timeLocked?'checked':''}>锁定时间</label><label>备注<textarea name="notes" rows="3" maxlength="3000">${e(planningFormNotes(stop))}</textarea></label><p class="form-note">开放时间和新相邻路段未核实时，推演会明确标记未知。</p><button type="submit" class="primary-btn" ${!editable()?'disabled':''}>保存节点</button></form>`,el=>formSubmit(el,async data=>{
    const changes=buildStopChanges(data,{stop,date:state.date,arrivalBufferMinutes:state.trip.preferences.arrivalBufferMinutes});
    await api(id?`${path()}/stops/${enc(id)}`:`${path()}/stops`,{method:id?'PATCH':'POST',body:id?{...expected(),changes}:{...expected(),date:state.date,stop:changes}});
    await refresh();closeDialog();notify('节点已保存。');
  }));
}
function progressDialog(action,id) {
  if(!requireValidTime())return;
  const stop=stopById(id);if(!stop)return;
  const current=stop.status==='IN_PROGRESS';
  const title=action==='skip'?(current?'结束当前项并保留实际记录':'确认跳过节点'):action==='complete'?'确认完成当前项':'开始此项';
  dialog(title,`<p><b>${e(stop.title)}</b></p><p>${action==='skip'?(current?'这会记录实际结束时间及终止原因，保留已发生的游览历史。':'这会将此项标记为已跳过。'):action==='complete'?'完成时间以服务器当前时间为准。':'这会记录实际开始时间。'}未来节点不会自动重新编排。</p><form>${action==='skip'?'<label>原因<textarea name="note" required maxlength="1000" rows="3"></textarea></label>':field('备注（可选）','note','','text','maxlength="1000"')}<button type="submit" class="primary-btn" ${!editable()?'disabled':''}>${e(title)}</button></form>`,el=>formSubmit(el,async data=>{
    if(scheduleWindow(displayedDashboard()).expired)throw new Error('已超过预设行程时间，请先重新设置时间。');
    await api(`${path()}/stops/${enc(id)}/${action}`,{method:'POST',body:{...expected(),note:data.get('note'),...(action==='skip' && current?{confirmEndCurrent:true}:{})}});
    await refresh();closeDialog();notify('实际进度已记录。');
  }));
}
async function moveStop(id,offset) {
  const ids=state.dashboard.stops.map(stop=>stop.id),index=ids.indexOf(id);
  [ids[index],ids[index+offset]]=[ids[index+offset],ids[index]];
  await api(`${path()}/reorder`,{method:'POST',body:{...expected(),date:state.date,stopIds:ids}});await refresh();notify('节点顺序已保存。');
}

async function simulate(scenario,parameters={}) {
  if(!requireValidTime())return;
  if(state.timePreview)return notify('请先返回实时，再调整正式行程。');
  if(!requireTrip())return;
  $('#simResult').textContent='正在计算预览；正式行程尚未更改…';
  try {
    const result=await api(`${path()}/simulations`,{method:'POST',body:{date:state.date,...expected(),scenario,parameters}});
    state.simulation=result;showSimulation(result);
    $('#simResult').textContent=result.status==='NEEDS_INPUT'?'需要补充信息，请查看问题后重新描述。':result.status==='NO_SOLUTION'?'当前约束下没有可采纳方案，请查看冲突。':`已生成 ${result.candidates.length} 个预览方案；正式行程未更改。`;
  }catch(error){$('#simResult').textContent=`推演未完成：${errorMessage(error)}`;throw error;}
}
async function customSimulate() {
  if(!requireValidTime())return;
  if(state.timePreview)return notify('请先返回实时，再调整正式行程。');
  if(!requireTrip())return;
  const text=$('#customInput').value.trim();if(!text)return notify('请输入具体变化，例如“当前延后30分钟”。');
  const parsed=await api(`${path()}/changes/parse`,{method:'POST',body:{date:state.date,text}});
  if(parsed.status!=='READY'){
    $('#simResult').textContent=(parsed.questions || []).join('；') || '请补充明确的变更与分钟数。';
    dialog('请补充行程变更',`<p>${String(parsed.mode || '').startsWith('LLM')?'模型解析 · 规则排程':'规则解析模式'}</p><p>${e(parsed.summary || '')}</p><ul>${(parsed.questions || []).map(q=>`<li>${e(typeof q==='string'?q:q.message || JSON.stringify(q))}</li>`).join('')}</ul><p>关闭后修改原描述再推演。</p>`);return;
  }
  await simulate(parsed.scenario,parsed.parameters);
}
function messages(items) {return (items || []).map(item=>`<li>${e(typeof item==='string'?item:item.message || item.description || item.code)}</li>`).join('');}
function showSimulation(result) {
  const candidates=result.candidates || [];
  dialog('调整预览与对比',`<p class="mode-note">规则模式 · 预览不会修改正式行程</p>${result.questions?.length?`<ul>${messages(result.questions)}</ul>`:''}${result.conflicts?.length?`<div class="conflicts"><b>冲突</b><ul>${messages(result.conflicts)}</ul></div>`:''}${!candidates.length?'<p>暂无可采纳方案，请修改条件后重新推演。</p>':''}<div class="candidate-grid">${candidates.map(candidate=>{
    const originalWarnings=candidate.warnings || [],warnings=planningWarnings(originalWarnings),conflicts=candidate.conflicts || [];
    const needsConfirm=candidate.feasibility==='CONDITIONAL' && originalWarnings.length>0;
    const adoptable=result.status==='READY' && candidate.feasibility!=='INFEASIBLE' && !conflicts.length;
    const grouped=summarizeCandidateWarnings(warnings,planningWarningMessage);
    const warningsHTML=grouped.summary.length?`<div class="candidate-warnings"><b>请核实</b><ul>${grouped.summary.map(text=>`<li>${e(text)}</li>`).join('')}</ul>${grouped.details.length?`<details class="warning-details"><summary>查看全部 ${grouped.details.length} 条核实明细</summary><ul>${grouped.details.map(text=>`<li>${e(text)}</li>`).join('')}</ul></details>`:''}</div>`:'';
    const confirmHTML=needsConfirm && adoptable && owner()?`<label class="check candidate-confirm"><input type="checkbox" data-plan-confirm data-candidate="${e(candidate.id)}">我已阅读上述待核实提醒，确认采纳此方案</label>`:'';
    return `<section class="candidate"><h3>${e(candidate.label)}</h3><p><b>${({FEASIBLE:'可行',CONDITIONAL:'有条件可行，需核实警告',INFEASIBLE:'不可行'})[candidate.feasibility] || e(candidate.feasibility)}</b></p><p>${e(candidate.explanation || '')}</p><div class="candidate-metrics"><span>步行 ${distance(candidate.metrics?.walkMeters)}</span><span>结束 ${time(candidate.metrics?.finishAt)}</span><span>余量 ${candidate.metrics?.slackMinutes ?? '待核实'} min</span></div><h4>变更</h4><ul>${candidate.diff?.length?candidate.diff.map(diff=>`<li><b>${e(diff.title || diff.type)}</b> ${e(diff.description)}</li>`).join(''):'<li>没有节点变更</li>'}</ul><details><summary>预览完整时间表</summary><ol>${(candidate.day?.stops || []).map(stop=>`<li>${time(stop.plannedStartAt)}–${time(stop.forecastEndAt || stop.plannedEndAt)} ${e(stop.title)} · ${statusName(stop.status)}</li>`).join('')}</ol></details>${conflicts.length?`<div class="conflicts"><b>冲突</b><ul>${messages(conflicts)}</ul></div>`:''}${warningsHTML}${confirmHTML}<button type="button" class="primary-btn" data-apply="${e(candidate.id)}" ${!adoptable || !owner() || needsConfirm?'disabled':''}>${owner()?'采纳此方案':'仅所有者可采纳'}</button></section>`;
  }).join('')}</div>`,el=>{
    el.querySelectorAll('input[data-plan-confirm]').forEach(input=>input.addEventListener('change',()=>{
      const btn=el.querySelector(`[data-apply="${CSS.escape(input.dataset.candidate)}"]`);
      if(btn)btn.disabled=!input.checked;
    }));
    el.querySelectorAll('[data-apply]').forEach(btn=>btn.addEventListener('click',()=>pending(el,async()=>{
      const candidate=candidates.find(c=>c.id===btn.dataset.apply);
      const original=candidate.warnings || [];
      const visible=planningWarnings(original);
      const needsConfirm=candidate.feasibility==='CONDITIONAL' && original.length>0;
      const confirmPlan=[...el.querySelectorAll('input[data-plan-confirm]:checked')].some(input=>input.dataset.candidate===candidate.id);
      if(needsConfirm && !confirmPlan)throw new Error('请先勾选确认已阅读上述待核实提醒。');
      const checked=confirmPlan?acknowledgedPlanWarnings(original,visible,visible.map(w=>w.code),true):[];
      await api(`${path()}/simulations/${enc(result.id)}/apply`,{method:'POST',body:{candidateId:candidate.id,expectedVersion:result.baseTripVersion,acknowledgedWarnings:checked}});
      await refresh();closeDialog();notify('方案已采纳，正式行程已更新。');
    })));
  });
}

async function navigationDialog() {
  if(!requireTrip())return;
  const shown=state.timePreview?.dashboard || state.dashboard,view=scheduleAt(shown),tripId=state.trip.id,loadId=state.loadId;
  const config=await api('/maps/config?provider=amap');
  if(state.trip?.id!==tripId || state.loadId!==loadId || (state.timePreview?.dashboard || state.dashboard)!==shown)return;
  dialog('高德地图与行程路线','',element=>mountTripMap(element,{provider:'amap',trip:state.trip,day:{...view.day,stops:view.stops,legs:view.legs},config,request:api}));
}
function mapDialog() {
  return navigationDialog();
}
async function aiWeatherDialog(){
  if(!requireTrip())return;
  const context=guideContext(),capabilities=await api('/capabilities');
  if(state.timePreview || guideKey(context)!==guideKey(guideContext()))return;
  state.capabilities=capabilities;guideStore.setContext(context);
  dialog('DeepSeek AI天气分析','',element=>{
    guideDialogActive=true;
    const dispose=mountAIGuide(element,{context,store:guideStore,capability:state.capabilities.aiGuide,autoGenerate:true,request:api,onWeatherFailure:()=>applyWeatherConditions({weather:null}),onCapabilities:capabilities=>{state.capabilities=capabilities;},onResult:guide=>{
      if(!guide.weatherInvalidated)applyWeatherConditions({weather:guide.weather || null});
      renderGuideWeather(document,weatherAnnotation(guide));
    }});
    return ()=>{guideDialogActive=false;dispose();};
  });
}
function placeDetailsDialog(id,scope='itinerary',trigger){
  if(!state.user || !state.trip || state.tripLoading || state.timePreview?.status==='LOADING')return;
  const simulated=state.timePreview?.status==='AVAILABLE' && state.timePreview.dashboard;
  const proposal=!state.timePreview && timelineController.getResult();
  const stops=scope==='simulation'?simulated?.stops:scope==='proposal'?(proposal?.isProposal?proposal.stops:null):!state.timePreview?state.dashboard?.stops:null;
  const stop=stops?.find(item=>String(item.id)===id);
  if(!stop)return;
  const card=trigger?.closest('[data-place-card]');
  const source=card?.querySelector('img[data-place-photo]:not([hidden])');
  const photoStart=source?.getBoundingClientRect();
  const city=state.trip.city,photo=loadedPlacePhoto(source) || photoForPlace(stop,city),platform=placeSearchLinks(stop,city);
  const official=scope==='itinerary';
  const platformCards=platform.links.map(link=>`<a class="place-platform" href="${e(link.url)}" target="_blank" rel="noopener noreferrer"><span class="place-platform-mark ${link.style}" aria-hidden="true">${link.initial}</span><span><b>${link.name}</b><small>${link.caption}</small></span><i aria-hidden="true">↗</i></a>`).join('');
  const address=stop.sourceType==='MOCK'?'':stop.place?.address;
  const start=time(stop.plannedStartAt),end=time(stop.forecastEndAt || stop.plannedEndAt);
  const overlay=`<div class="place-detail-caption"><div class="place-detail-city">${e(city)}${scope==='proposal'?' · 行程建议':scope==='simulation'?' · 时间模拟':''}</div><h2 data-place-title>${e(stop.title)}</h2><div class="place-detail-time" aria-label="计划时间">${start} – ${end}</div><button type="button" class="place-detail-more" data-place-more>查看攻略 <span aria-hidden="true">↓</span></button></div>`;
  dialog(stop.title,`
    ${placePhotoHTML(photo,{detail:true,overlay,lookupId:scope!=='proposal' && (photo?.imageId || canFindPlacePhoto(stop))?stop.id:null})}
    <div class="place-detail-body">
      ${address?`<p class="place-detail-address">${e(address)}</p>`:''}
      <section class="place-discovery"><h3 tabindex="-1">在其他平台看看</h3><p>搜索「${e(platform.query)}」。部分平台可能需要登录或在 App 打开。</p><div class="place-platforms">${platformCards}</div></section>
      ${official?`<section class="place-detail-introduction"><h3>景点介绍</h3><button type="button" class="txt-btn" data-place-load-introduction>查询景点介绍</button><div class="place-introduction" data-place-introduction hidden></div></section>`:''}
    </div>`,element=>{
    element.classList.add('place-detail-dialog');
    element.querySelector('#dialogTitle').remove();
    element.querySelector('[data-place-title]').id='dialogTitle';
    element.scrollTop=0;
    const cancelFlight=expandPlacePhoto(element,source,photoStart);
    element.querySelector('[data-place-more]').addEventListener('click',()=>{
      cancelFlight?.();
      element.querySelector('.place-discovery h3').focus({preventScroll:true});
      element.querySelector('.place-detail-body').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    });
    introductionDialogActive=true;
    let dispose;
    const startIntroduction=()=>{
      if(dispose)return;
      const view=element.querySelector('[data-place-introduction]');
      view.hidden=false;
      element.querySelector('[data-place-load-introduction]').hidden=true;
      dispose=mountPlaceIntroduction(element,{
        getContext:()=>state.user && state.trip && state.dashboard?.stops.some(item=>String(item.id)===id)?{
          accountId:state.user.id,tripId:state.trip.id,stopId:id,date:state.date,version:state.trip.version,loadEpoch:state.loadId,city,placeName:stop.place?.name || stop.title,
        }:null,
        request:api,onUnauthorized:showError,
      });
    };
    if(official){
      element.querySelector('[data-place-load-introduction]').addEventListener('click',startIntroduction,{once:true});
    }
    return ()=>{introductionDialogActive=false;cancelFlight?.();dispose?.();};
  });
}
function exportDialog() {
  if(state.tripLoading)return notify('正在载入行程，请稍后再导出。');
  const trip=state.trip,date=state.date;
  const content=`<label>导出范围<select autofocus data-export-scope>${date?`<option value="day">当前日期 · ${e(date)}</option>`:''}<option value="all">整趟行程</option></select></label>
    <label>行程文字<textarea data-export-preview rows="12" readonly></textarea></label>
    <div class="dialog-actions"><button class="primary-btn" type="button" data-export-copy>一键复制</button></div>
    <p data-export-status role="status" aria-live="polite"></p>`;
  dialog('导出行程文字',content,element=>mountTripExport(element,trip,date));
}

const actions={
  'route-timeline-stop':revealTimelineStop,'route-map-stop':revealMapStop,
  'inline-map-retry':()=>loadInlineMap(),
  'time-settings':()=>timeSettingsDialog({mode:'preview',expired:scheduleWindow(displayedDashboard()).expired}),'reset-time':()=>timeSettingsDialog({expired:true}),'time-live':()=>timePreview.reset(),'time-weather':()=>state.timePreview?.at && timePreview.run(state.timePreview.displayAt || state.timePreview.at),
  'place-details':(id,element)=>placeDetailsDialog(id,element.dataset.placeScope,element),
  'hero-image-refresh':()=>{coverGallery.showCity();return heroImage.refresh();},'hero-image-restore':()=>{coverGallery.showCity();heroImage.restore();},
  auth:()=>authDialog(),account:()=>accountDialog(),trips:()=>tripsDialog(),'trip-trash':()=>tripTrashDialog(),'create-trip':()=>createTripDialog(),dates:()=>datesDialog(),preferences:()=>preferencesDialog(),
  refresh:()=>requireTrip() && refresh(),'weather-search':()=>requireTrip() && weatherSearch.run(),'refresh-routes':()=>refreshRoutesDialog(),'add-stop':()=>stopDialog(),'edit-stop':id=>stopDialog(id),complete:id=>progressDialog('complete',id),start:id=>progressDialog('start',id),skip:id=>progressDialog('skip',id),
  delay:id=>simulate('DELAY',{minutes:30,targetStopId:id}),'move-up':id=>moveStop(id,-1),'move-down':id=>moveStop(id,1),map:()=>mapDialog(),amap:()=>navigationDialog(),'ai-guide':()=>requireValidTime() && timelineController.run(),'ai-weather':()=>aiWeatherDialog(),'ai-itinerary-regenerate':()=>requireValidTime() && timelineController.run({force:true}),'ai-itinerary-original':()=>returnOriginalTimeline(),'ai-itinerary-copy':()=>copyAITimeline(),'ai-itinerary-save':()=>requireValidTime() && timelineController.save(),export:()=>requireTrip() && exportDialog(),
  report:()=>{$('#simulate').scrollIntoView({behavior:'smooth'});$('#customInput').focus();},
  scenario:(_,el)=>{if(!requireTrip())return;document.querySelectorAll('.scene').forEach(btn=>btn.classList.toggle('active',btn===el));const scenario=el.dataset.scenario;const target= scenario==='QUEUE'?(state.dashboard.next || state.dashboard.current):state.dashboard.current;return simulate(scenario,scenario==='RAIN'?{}:{minutes:scenario==='DELAY'?30:scenario==='QUEUE'?45:25,...(target?{targetStopId:target.id}:{})});},
};
document.addEventListener('click',event=>{
  const element=event.target.closest('[data-action]');if(!element)return;
  event.preventDefault();const action=actions[element.dataset.action];if(!action)return;
  if(state.timePreview && !['time-settings','reset-time','time-live','time-weather','trips','trip-trash','dates','account','auth','hero-image-refresh','hero-image-restore','amap','map','inline-map-retry','route-timeline-stop','route-map-stop','place-details'].includes(element.dataset.action))return notify('当前为时间模拟，点击“返回实时”后可操作正式行程。');
  pending(element,()=>action(element.dataset.id,element));
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && timelineController.isPending() && !document.querySelector('dialog[open]')){
    event.preventDefault();
    returnOriginalTimeline();
  }
});
document.addEventListener('error',event=>{
  const photo=event.target;if(!photo.matches?.('[data-place-photo]') || !photo.isConnected || photo.closest('[data-photo-lookup]'))return;
  photo.hidden=true;
  if(photo.nextElementSibling)photo.nextElementSibling.hidden=false;
  const credit=photo.closest('figure')?.querySelector('figcaption');
  if(credit)credit.hidden=true;
},true);
$('#simulateBtn').addEventListener('click',()=>pending($('#simulate'),customSimulate));
$('#customInput').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();$('#simulateBtn').click();}});
document.querySelectorAll('.nav a').forEach(link=>link.addEventListener('click',()=>{
  document.querySelectorAll('.nav a').forEach(a=>{a.classList.remove('active');a.removeAttribute('aria-current');});link.classList.add('active');link.setAttribute('aria-current','page');
}));
window.addEventListener('unhandledrejection',event=>{event.preventDefault();showError(event.reason instanceof Error?event.reason:new Error('操作失败，请刷新后重试。'));});
async function init() {
  renderShell(null,{});renderEmpty('正在连接本地服务…');
  try {state.capabilities=await api('/capabilities');}catch(error){notify(errorMessage(error));}
  try {const user=await api('/auth/me');if(user){state.user=user;setCsrfToken(user.csrfToken);renderShell(user,state.capabilities);await loadTrips();return;}}
  catch(error){if(error.status!==401){renderEmpty(errorMessage(error));return;}}
  renderShell(null,state.capabilities);renderEmpty('请登录、注册或明确选择进入演示。');authDialog();
}
startLiveClock({onTick:now=>{
  if(state.dashboard && !state.tripLoading && !state.timePreview){const view=scheduleAt(state.dashboard,now);renderScheduleProgress(view);inlineMap.updateProgress(view.stops);}
  updateScheduleWindow(now);
  const proposal=timelineController.getResult();
  if(!state.timePreview && !timelineController.isPending() && proposalTimeExpired(proposal,now) && !document.querySelector('[data-ai-proposal-expired]'))
    renderAITimelineState({status:'READY',result:proposal});
}});
init();
