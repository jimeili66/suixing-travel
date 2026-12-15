import {waypointsForDay,loadMapSDK,createMapAdapter} from './maps.js?v=inline-map-20261116';
import {escapeHTML as e,statusName} from './render.js';
import {scheduleStatus} from './schedule-clock.js?v=expired-stops-1';

const COLORS={COMPLETED:'#7b8781',SKIPPED:'#7b8781',IN_PROGRESS:'#0f7a68',PLANNED:'#c47a35'};
const CACHE_TTL=30*60*1000,CACHE_LIMIT=128;
const validPoint=point=>!!point && Number.isFinite(point.lon) && Number.isFinite(point.lat) && Math.abs(point.lon)<=180 && Math.abs(point.lat)<=90;
const ordered=stops=>[...(stops || [])].sort((a,b)=>Number.isFinite(a.order) && Number.isFinite(b.order)?a.order-b.order:0);

/** The itinerary panel is an authorized, name-based map preview. Candidates stay unconfirmed. */
export function createInlineMap({root,request,loadSDK=loadMapSDK,createAdapter=createMapAdapter}){
  const canvas=root.querySelector('.map'),status=root.querySelector('[data-inline-map-status]'),list=root.querySelector('[data-inline-map-points]'),stamp=root.querySelector('.stamp');
  const cache=new Map();let current=null,generation=0,focusRequest=0;
  function setState(state,message,label){
    root.setAttribute('data-inline-map-state',state);root.setAttribute('aria-busy',state==='loading'?'true':'false');
    status.textContent=message;if(stamp)stamp.textContent=label;
  }
  function renderPoints(session){
    list.innerHTML=session.rows.map(row=>{
      const located=!!row.point,detail=row.error?'未定位 · 请打开完整地图核对':located?row.confirmed?'已保存坐标':`候选位置 · 待确认${row.candidate?.label?` · ${row.candidate.label}`:''}`:'正在查询位置…';
      return `<li class="inline-map-point${located && !row.confirmed?' candidate':''}${row.error?' unlocated':''}" data-status="${e(row.status)}"><button type="button" data-inline-map-focus="${row.number}"${row.id===session.selectedId?' aria-current="true"':''}${located?'':' disabled'} aria-label="${e(`${row.number}. ${row.title}，${row.progressLabel}，${detail}`)}"><span class="inline-map-number" style="background:${row.color}">${row.number}</span><span><span class="inline-map-point-name">${e(row.title)}</span><span class="inline-map-point-detail">${e(row.progressLabel)} · ${e(detail)}</span></span></button></li>`;
    }).join('');
  }
  function invalidate(){
    ++generation;++focusRequest;
    if(current){current.controller.abort();current.adapter?.destroy();current=null;}
    canvas.textContent='正在等待行程地图。';list.innerHTML='';setState('idle','正在等待行程地图。','高德地图');
  }
  function updateProgress(stops){
    if(!current)return;
    const byId=new Map((stops || []).map(stop=>[stop.id,stop]));let changed=false,markersChanged=false;
    for(const row of current.rows){
      const stop=byId.get(row.id);if(!stop)continue;
      const label=scheduleStatus(stop) || statusName(stop.status);
      if(row.status!==stop.status || row.progressLabel!==label){
        if(row.status!==stop.status)markersChanged=true;
        row.status=stop.status;row.color=COLORS[stop.status] || COLORS.PLANNED;row.progressLabel=label;changed=true;
      }
    }
    if(changed)renderPoints(current);
    if(markersChanged)current.adapter?.showMarkers(current.rows);
  }
  function cached(key){
    const entry=cache.get(key);if(!entry)return null;
    if(Date.now()-entry.at>=CACHE_TTL){cache.delete(key);return null;}
    cache.delete(key);cache.set(key,entry);return {...entry.result};
  }
  function remember(key,result){
    cache.delete(key);cache.set(key,{at:Date.now(),result:{...result}});
    while(cache.size>CACHE_LIMIT)cache.delete(cache.keys().next().value);
  }
  async function load({accountId,trip,day}={}){
    if(accountId==null || !trip || !day){invalidate();canvas.textContent='登录并选择行程后显示地图。';setState('idle','登录并选择行程后显示地图。','高德地图');return;}
    const stops=ordered(day.stops),rows=waypointsForDay(trip,{...day,stops}).map((row,index)=>({...row,progressLabel:scheduleStatus(stops[index]) || statusName(row.status)}));
    // Status and countdown changes do not change geometry or restart location lookups.
    const key=JSON.stringify([accountId,trip.id,trip.city,trip.dataMode,day.date,rows.map(({id,title,query,point})=>({id,title,query,point}))]);
    if(current?.key===key && !current.failed){updateProgress(stops);return current.promise;}
    invalidate();
    const session={key,accountId,rows,controller:new AbortController(),adapter:null,failed:false,generation,promise:null};current=session;
    const active=()=>current===session && session.generation===generation && !session.controller.signal.aborted;
    if(!rows.length){canvas.textContent='所选日期暂无行程地点。';list.innerHTML='<li class="inline-map-empty">这个日期没有行程地点。</li>';setState('empty','所选日期暂无地点，添加行程后显示地图。','暂无地点');return;}
    canvas.textContent='正在加载高德地图…';renderPoints(session);setState('loading','正在加载高德地图并查询行程地点…','加载中');
    session.promise=(async()=>{
      try{
        const config=await request('/maps/config?provider=amap',{signal:session.controller.signal});if(!active())return;
        if(!config?.available)throw new Error(config?.reason || '高德地图尚未配置，请打开完整地图查看配置。');
        const sdk=await loadSDK('amap',config);if(!active())return;
        canvas.textContent='';
        session.adapter=createAdapter('amap',sdk,canvas,{city:trip.city || '',signal:session.controller.signal,preferPOI:true});
        for(const row of session.rows){
          if(!active())return;
          try{
            if(row.point){
              const converted=await session.adapter.convert(row.point);if(!active())return;
              if(!validPoint(converted))throw new Error('坐标转换未返回可用位置。');row.point=converted;
            }else{
              const lookupKey=JSON.stringify([accountId,row.city,row.query]);
              const hit=cached(lookupKey),result=hit || await session.adapter.resolve(row.query,row.city);if(!active())return;
              if(!validPoint(result))throw new Error('未查询到可用位置。');
              if(!hit)remember(lookupKey,result);row.candidate={...result};row.point={lon:result.lon,lat:result.lat,coordSystem:result.coordSystem};
              row.confirmed=false;row.requiresConfirmation=true;
            }
          }catch(error){
            if(!active() || error.name==='AbortError')return;
            row.point=null;row.confirmed=false;row.requiresConfirmation=true;row.error=error.message || '未查询到位置。';session.failed=true;
          }
        }
        if(!active())return;
        session.adapter.showMarkers(session.rows);session.adapter.fit(session.rows);renderPoints(session);
        const resolved=session.rows.filter(row=>row.point).length,candidates=session.rows.filter(row=>row.point && !row.confirmed).length;
        const message=`已标注 ${resolved}/${session.rows.length} 个地点${candidates?'，虚线标记为待核对候选。':'。'}${session.failed?'部分地点未定位，可重试或打开完整地图核对。':''}`;
        setState(session.failed?'partial':'ready',message,candidates?'候选位置待确认':resolved?'高德地图':'未定位');
        session.ready=true;
      }catch(error){
        if(!active() || error.name==='AbortError')return;
        session.failed=true;session.adapter?.destroy();session.adapter=null;
        canvas.textContent='地图未加载，请重试。';
        session.rows.forEach(row=>{row.point=null;row.confirmed=false;row.error=error.message || '地图暂不可用。';});renderPoints(session);
        setState('error',`${error.message || '地图暂不可用。'} 可重试或打开完整地图。`,'地图未加载');
      }
    })();
    return session.promise;
  }
  async function focusStop(id){
    const session=current,requestId=++focusRequest;
    if(!session)return 'unavailable';
    const row=session.rows.find(row=>String(row.id)===String(id));
    if(!row)return 'stale';
    if(!session.ready)await session.promise;
    if(current!==session || requestId!==focusRequest)return 'stale';
    if(!session.adapter)return 'unavailable';
    if(!row.point)return 'unlocated';
    try{session.adapter.fit([row]);}catch{return 'unavailable';}
    session.selectedId=row.id;
    for(const control of list.querySelectorAll?.('[data-inline-map-focus]') || []){
      if(Number(control.dataset.inlineMapFocus)===row.number)control.setAttribute('aria-current','true');
      else control.removeAttribute('aria-current');
    }
    return 'focused';
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest?.('[data-inline-map-focus]');if(!button || button.disabled)return;
    const row=current?.rows.find(row=>row.number===Number(button.dataset.inlineMapFocus));
    if(row)void focusStop(row.id);
  });
  return {load,invalidate,updateProgress,focusStop,cancelFocus:()=>{++focusRequest;}};
}
