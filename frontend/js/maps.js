import {escapeHTML as e,statusName,distance} from './render.js';

const COLORS={COMPLETED:'#7b8781',SKIPPED:'#7b8781',IN_PROGRESS:'#0f7a68',PLANNED:'#c47a35'};
const MODES={WALK:'步行',TRANSIT:'公交',DRIVE:'驾车'};
const VALID_SYSTEMS=new Set(['GCJ02','WGS84','BD09']);
function validPoint(value) {return !!value && typeof value.lon==='number' && typeof value.lat==='number' && Number.isFinite(value.lon) && Number.isFinite(value.lat) && Math.abs(value.lon)<=180 && Math.abs(value.lat)<=90;}
function coordinate(value) {
  if(!value)return null;
  const lon=Array.isArray(value)?value[0]:value.getLng?.() ?? value.lng ?? value.lon;
  const lat=Array.isArray(value)?value[1]:value.getLat?.() ?? value.lat;
  return validPoint({lon,lat})?{lon,lat}:null;
}
export function waypointsForDay(trip,day) {
  return (day.stops || []).map((stop,index)=>{
    const place=stop.place || {};
    const stored={lon:place.lon,lat:place.lat,coordSystem:place.coordSystem};
    const trusted=trip.dataMode!=='DEMO' && stop.sourceType!=='MOCK' && validPoint(stored) && VALID_SYSTEMS.has(stored.coordSystem);
    return {id:stop.id,number:index+1,title:stop.title,query:place.name || stop.title,city:trip.city || '',status:stop.status,color:COLORS[stop.status] || COLORS.PLANNED,point:trusted?stored:null,confirmed:trusted,requiresConfirmation:!trusted,source:trusted?'已保存坐标':trip.dataMode==='DEMO'?'DEMO：只按地点名称查询':'需按地点名称查询',error:null,candidate:null};
  });
}
export function visibleWaypoints(rows,scope='ALL') {
  if(scope!=='REMAINING')return rows;
  let first=rows.findIndex(row=>row.status==='IN_PROGRESS');
  if(first<0)first=rows.findIndex(row=>row.status==='PLANNED');
  return first<0?[]:rows.slice(first).filter(row=>row.status!=='SKIPPED' && row.status!=='COMPLETED');
}
export function adjacentLegs(rows,limit=10) {
  // An intentional skip removes a navigation destination. An unresolved retained
  // destination stays in the sequence and blocks both adjacent queries.
  const retained=rows.filter(row=>row.status!=='SKIPPED');
  return retained.slice(0,-1).map((from,index)=>{
    const to=retained[index+1];
    const status=!from.point || !to.point?'UNRESOLVED':!from.confirmed || !to.confirmed?'NEEDS_CONFIRMATION':index>=limit?'DEFERRED':'PENDING';
    return {id:`${from.id}:${to.id}`,from,to,status,result:null,error:null};
  });
}
function abortError(){const error=new Error('地图操作已取消');error.name='AbortError';return error;}
export function callbackTask(register,{signal,timeoutMs=15000,label='地图服务'}={}) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(abortError());
    let finished=false,cleanup;
    const done=(error,value)=>{
      if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);
      try{cleanup?.();}catch{}
      error?reject(error):resolve(value);
    };
    const cancel=()=>done(abortError());
    const timer=setTimeout(()=>done(new Error(`${label}超时，请重试或检查服务权限。`)),timeoutMs);
    signal?.addEventListener('abort',cancel,{once:true});
    try{cleanup=register(done);if(finished)cleanup?.();}catch(error){done(error);}
  });
}

const SDK_CACHE=new WeakMap();let callbackSequence=0;
export function loadMapSDK(provider,config,{window:win=globalThis.window,document:doc=globalThis.document,timeoutMs=20000}={}) {
  if(!['amap','baidu'].includes(provider))return Promise.reject(new Error('不支持的地图服务。'));
  if(!config?.available || !config.browserKey)return Promise.reject(new Error(config?.reason || '地图浏览器密钥尚未配置。'));
  if(provider==='amap' && config.securityProxyPath!=='/_AMapService')return Promise.reject(new Error('高德安全代理尚未正确配置。'));
  let cache=SDK_CACHE.get(win);if(!cache){cache=new Map();SDK_CACHE.set(win,cache);}
  const existing=cache.get(provider);
  if(existing){if(existing.key!==config.browserKey)return Promise.reject(new Error('地图配置已变化，请刷新页面后重试。'));return existing.promise;}
  if(provider==='amap')win._AMapSecurityConfig={serviceHost:`${win.location.origin}/_AMapService`};
  const callback=`__suixingMap${provider}${++callbackSequence}`;
  const script=doc.createElement('script');script.async=true;
  const url=new URL(provider==='amap'?'https://webapi.amap.com/maps':'https://api.map.baidu.com/api');
  url.searchParams.set('v',provider==='amap'?'2.0':'4.0');url.searchParams.set(provider==='amap'?'key':'ak',config.browserKey);url.searchParams.set('callback',callback);
  if(provider==='amap')url.searchParams.set('plugin','AMap.Geocoder,AMap.PlaceSearch,AMap.Walking,AMap.Driving,AMap.Transfer');
  script.src=url.href;
  const promise=callbackTask(done=>{
    win[callback]=()=>{
      const sdk=provider==='amap'?win.AMap:win.BMap;
      if(!sdk?.Map)return done(new Error('地图 SDK 未返回可用实例，请检查密钥类型与域名白名单。'));
      if(provider==='amap' && sdk.plugin)sdk.plugin(['AMap.Geocoder','AMap.PlaceSearch','AMap.Walking','AMap.Driving','AMap.Transfer'],()=>done(null,sdk));
      else done(null,sdk);
    };
    script.onerror=()=>done(new Error('地图 SDK 加载失败，请检查网络、浏览器密钥及域名白名单。'));
    doc.head.appendChild(script);
    return ()=>{script.onerror=null;win[callback]=()=>{};};
  },{timeoutMs,label:'地图 SDK 加载'});
  const entry={key:config.browserKey,promise};cache.set(provider,entry);
  promise.catch(()=>{if(cache.get(provider)===entry)cache.delete(provider);script.remove();});
  return promise;
}

function pathsFrom(values) {
  const fragments=[];
  for(const path of values || []){
    let fragment=[];
    for(const value of path || []){const point=coordinate(value);if(point)fragment.push(point);else{if(fragment.length>=2)fragments.push(fragment);fragment=[];}}
    if(fragment.length>=2)fragments.push(fragment);
  }
  return fragments;
}
const numeric=value=>typeof value==='number' && Number.isFinite(value)?value:null;
export function normalizeAMapRoute(result,mode) {
  const route=mode==='TRANSIT'?result.plans?.[0]:result.routes?.[0];
  if(!route)throw new Error('地图服务没有返回可用路线。');
  const paths=[],steps=[];
  function addSteps(items){for(const step of items || []){if(step.path)paths.push(step.path);if(step.instruction)steps.push(String(step.instruction));}}
  addSteps(route.steps);
  for(const segment of route.segments || []) {
    addSteps(segment.walking?.steps);
    if(segment.transit?.path)paths.push(segment.transit.path);
    if(segment.railway?.path)paths.push(segment.railway.path);
    for(const line of segment.transit?.lines || []){if(line.path)paths.push(line.path);if(line.name)steps.push(`乘坐 ${line.name}${line.departure_stop?.name?`，${line.departure_stop.name} 上车`:''}${line.arrival_stop?.name?`，${line.arrival_stop.name} 下车`:''}`);}
    if(segment.railway?.name)steps.push(`乘坐 ${segment.railway.name}`);
  }
  if(!paths.length && Array.isArray(route.path))paths.push(route.path);
  return {paths:pathsFrom(paths),steps,distanceMeters:numeric(route.distance),durationSeconds:numeric(route.time),provider:'amap'};
}
function normalizeBaiduRoute(result,mode) {
  const plan=result?.getPlan?.(0);if(!plan)throw new Error('百度没有返回可用路线方案。');
  const paths=[],steps=[];
  const stepGroups=[];let stepOrder='CHRONOLOGICAL';
  function walking(route,target=steps){
    const path=route?.getPath?.();if(path)paths.push(path);
    for(let j=0;j<(route?.getNumSteps?.() || 0);j++){const description=route.getStep(j)?.getDescription?.(false);if(description)target.push(String(description));}
  }
  function riding(line,target=steps){
    const path=line?.getPath?.();if(path)paths.push(path);
    const title=line?.title || line?.name || '未命名线路';
    const on=line?.getGetOnStop?.(),off=line?.getGetOffStop?.(),onName=on?.title || on?.name,offName=off?.title || off?.name;
    target.push(`乘坐 ${title}${onName?`，${onName} 上车`:''}${offName?`，${offName} 下车`:''}`);
  }
  if(mode==='TRANSIT'){
    let ordered=null;
    if(typeof plan.getNumTotal==='function' && typeof plan.getTotal==='function'){
      try{
        const count=plan.getNumTotal();
        if(Number.isInteger(count) && count>0 && count<=1000){
          const segments=Array.from({length:count},(_,i)=>({segment:plan.getTotal(i),type:plan.getTotalType?.(i)}));
          if(segments.every(({segment})=>!!segment))ordered=segments;
        }
      }catch{}
    }
    if(ordered){
      for(const {segment,type} of ordered){
        if(type===1 || (type!==0 && typeof segment.getNumSteps!=='function'))riding(segment);
        else walking(segment);
      }
    }else{
      stepOrder='GROUPED';const walkSteps=[],rideSteps=[];
      for(let i=0;i<(plan.getNumRoutes?.() || 0);i++)walking(plan.getRoute(i),walkSteps);
      for(let i=0;i<(plan.getNumLines?.() || 0);i++)riding(plan.getLine(i),rideSteps);
      if(walkSteps.length)stepGroups.push({label:'步行段资料',steps:walkSteps});
      if(rideSteps.length)stepGroups.push({label:'乘车段资料',steps:rideSteps});
    }
  }else for(let i=0;i<(plan.getNumRoutes?.() || 0);i++)walking(plan.getRoute(i));
  // Provider summaries can contain markup. Keep them as plain text, never innerHTML.
  const providerSummary=plan.getDescription?String(plan.getDescription(false)):'';
  if(!steps.length && stepOrder==='CHRONOLOGICAL' && providerSummary)steps.push(providerSummary);
  return {paths:pathsFrom(paths),steps,stepOrder,stepGroups,providerSummary,distanceMeters:numeric(plan.getDistance?.(false)),durationSeconds:numeric(plan.getDuration?.(false)),provider:'baidu'};
}
function sdkError(result,fallback) {return new Error(typeof result==='string'?result:result?.info || result?.message || fallback);}
export function routeDetailsHTML(result) {
  if(result.stepOrder==='GROUPED')return `<p class="map-inline-error">服务未提供步行与乘车段的完整先后顺序；以下按类型分组展示，不作为逐步导航顺序。</p>${result.providerSummary?`<p>服务商方案概述：${e(result.providerSummary)}</p>`:''}${(result.stepGroups || []).map(group=>`<section><h4>${e(group.label)}</h4><ul>${group.steps.map(step=>`<li>${e(step)}</li>`).join('')}</ul></section>`).join('') || '<p>服务未提供分组路线资料。</p>'}`;
  return `<ol>${result.steps.length?result.steps.map(step=>`<li>${e(step)}</li>`).join(''):'<li>服务未提供详细步骤。</li>'}</ol>`;
}

export function createMapAdapter(provider,sdk,container,{city='',signal,timeoutMs=15000,preferPOI=false}={}) {
  const controller=new AbortController();
  const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();
  const tasks=new Set(),markers=[],lines=[],markerIds=new WeakMap();let destroyed=false;
  const map=provider==='amap'?new sdk.Map(container,{zoom:12,viewMode:'2D',resizeEnable:true}):new sdk.Map(container);
  if(provider==='baidu'){map.enableScrollWheelZoom?.(true);if(city)map.centerAndZoom(city,12);}
  const native=point=>provider==='amap'?new sdk.LngLat(point.lon,point.lat):new sdk.Point(point.lon,point.lat);
  const task=(register,label)=>callbackTask(register,{signal:controller.signal,timeoutMs,label});
  function serviceTask(service,register,label) {
    tasks.add(service);
    return task(done=>{register(done);return ()=>{tasks.delete(service);service.clear?.();service.clearResults?.();};},label);
  }
  async function resolve(name,lookupCity=city) {
    if(!name)throw new Error('缺少可查询的地点名称。');
    if(provider==='amap'){
      const poiResult=found=>({...coordinate(found.location),coordSystem:'GCJ02',label:`${found.name || name}${found.address?` · ${found.address}`:''}`,method:'POI 名称候选'});
      const searchPOIs=query=>{
        const search=new sdk.PlaceSearch({city:lookupCity,citylimit:true,pageSize:preferPOI?10:1});
        return serviceTask(search,done=>search.search(query,(status,result)=>{
          const found=(result?.poiList?.pois || []).filter(poi=>coordinate(poi.location));
          status==='complete' && found.length?done(null,found):done(sdkError(result,'未找到该地点，请检查地点名称。'));
        }),'地点检索');
      };
      if(preferPOI && sdk.PlaceSearch){
        // Exhibition/subvenue titles can geocode to another district. Query the
        // supplied title first, then its parent venue; every result remains a candidate.
        const parent=String(name).split(/[·・]/)[0].trim(),queries=[name];if(parent && parent!==name)queries.push(parent);
        const normalized=value=>String(value || '').replace(/\s/g,'');let candidate;
        for(const query of queries){
          try{
            const pois=await searchPOIs(query),exact=pois.find(poi=>normalized(poi.name)===normalized(query));
            if(exact)return poiResult(exact);
            candidate ||= pois[0];
          }catch(error){if(error.name==='AbortError')throw error;}
        }
        if(candidate)return poiResult(candidate);
      }
      try {
        const geocoder=new sdk.Geocoder({city:lookupCity});
        return await task(done=>{geocoder.getLocation(name,(status,result)=>{
          const found=result?.geocodes?.[0],point=coordinate(found?.location);
          status==='complete' && point?done(null,{...point,coordSystem:'GCJ02',label:found.formattedAddress || name,method:'名称地理编码'}):done(sdkError(result,'地点名称未解析到坐标。'));
        });},'地点解析');
      }catch(error){if(error.name==='AbortError' || !sdk.PlaceSearch)throw error;}
      return poiResult((await searchPOIs(name))[0]);
    }
    const geocoder=new sdk.Geocoder();
    return task(done=>{geocoder.getPoint(name,(point,detail)=>{
      const found=coordinate(point);found?done(null,{...found,coordSystem:'BD09',label:detail?.address || name,method:'名称地理编码'}):done(new Error('百度未解析到该地点，请检查地点名称。'));
    },lookupCity);},'地点解析');
  }
  async function convert(point) {
    if(!validPoint(point) || !VALID_SYSTEMS.has(point.coordSystem))throw new Error('地点坐标或坐标系统无效。');
    const target=provider==='amap'?'GCJ02':'BD09';
    if(point.coordSystem===target)return {...point};
    if(provider==='amap'){
      if(!sdk.convertFrom)throw new Error('高德坐标转换不可用，请按地点名称查询。');
      return task(done=>{sdk.convertFrom([point.lon,point.lat],point.coordSystem==='WGS84'?'gps':'baidu',(status,result)=>{
        const found=coordinate(result?.locations?.[0]);status==='complete' && found?done(null,{...found,coordSystem:target}):done(sdkError(result,'坐标转换失败。'));
      });},'坐标转换');
    }
    if(!sdk.Convertor)throw new Error('百度坐标转换不可用，请按地点名称查询。');
    return task(done=>{new sdk.Convertor().translate([native(point)],point.coordSystem==='WGS84'?1:3,5,result=>{
      const found=coordinate(result?.points?.[0]);result?.status===0 && found?done(null,{...found,coordSystem:target}):done(new Error(`百度坐标转换失败（状态 ${result?.status ?? '未知'}）。`));
    });},'坐标转换');
  }
  async function route(from,to,mode) {
    if(!MODES[mode] || !validPoint(from) || !validPoint(to))throw new Error('路线端点或出行方式无效。');
    if(provider==='amap'){
      const Class=sdk[{WALK:'Walking',DRIVE:'Driving',TRANSIT:'Transfer'}[mode]];if(!Class)throw new Error('所选路线插件不可用，请重试地图加载。');
      const service=new Class({city,cityd:city,hideMarkers:true,extensions:'all'});
      return serviceTask(service,done=>{
        const callback=(status,result)=>{if(status!=='complete')return done(sdkError(result,'高德未找到可用路线。'));try{done(null,normalizeAMapRoute(result,mode));}catch(error){done(error);}};
        mode==='DRIVE'?service.search(native(from),native(to),{},callback):service.search(native(from),native(to),callback);
      },'路线查询');
    }
    const Class=sdk[{WALK:'WalkingRoute',DRIVE:'DrivingRoute',TRANSIT:'TransitRoute'}[mode]];if(!Class)throw new Error('所选百度路线服务不可用。');
    let service;
    return task(done=>{
      service=new Class(city || map,{onSearchComplete:result=>{
        if(service.getStatus()!==0)return done(new Error(`百度路线查询失败（状态 ${service.getStatus()}），请检查密钥权限或更换方式。`));
        try{done(null,normalizeBaiduRoute(result,mode));}catch(error){done(error);}
      }});tasks.add(service);service.search(native(from),native(to));
      return ()=>{tasks.delete(service);service.clearResults?.();};
    },'路线查询');
  }
  function clearOverlays(items){for(const item of items.splice(0)){provider==='amap'?map.remove(item):map.removeOverlay(item);}}
  function showMarkers(rows) {
    clearOverlays(markers);
    for(const row of rows){if(!row.point)continue;
      let marker;
      if(provider==='amap')marker=new sdk.Marker({position:native(row.point),title:`${row.number}. ${row.title}${!row.confirmed?' · 候选位置待确认':''}`,content:`<span class="trip-map-pin${!row.confirmed?' candidate-pin':''}" style="background:${row.color}">${row.number}</span>`,anchor:'bottom-center'});
      else {
        const options={title:`${row.number}. ${row.title}${!row.confirmed?' · 候选位置待确认':''}`};
        if(sdk.Icon && sdk.Size){const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="34" height="42"><path d="M17 41 4 24A16 16 0 1 1 30 24Z" fill="${row.color}" stroke="white" stroke-width="2"/><text x="17" y="23" font-size="15" font-family="sans-serif" font-weight="bold" text-anchor="middle" fill="white">${row.number}</text></svg>`;options.icon=new sdk.Icon(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,new sdk.Size(34,42));}
        marker=new sdk.Marker(native(row.point),options);
        const label=new sdk.Label(`${row.number}. ${e(row.title)}${!row.confirmed?'（待确认）':''}`,sdk.Size?{offset:new sdk.Size(18,-10)}:{});label.setStyle?.({color:row.color,borderColor:row.color,padding:'3px 6px',borderRadius:'5px',fontSize:'11px'});marker.setLabel?.(label);
      }
      provider==='amap'?map.add(marker):map.addOverlay(marker);markers.push(marker);markerIds.set(marker,row.id);
    }
  }
  function showRoutes(results,selected=false) {
    clearOverlays(lines);
    for(const result of results){for(const path of result?.paths || []){if(path.length<2)continue;
      const options={path:path.map(native),strokeColor:selected?'#0f7a68':'#608c80',strokeWeight:selected?6:4,strokeOpacity:.85};
      const line=provider==='amap'?new sdk.Polyline(options):new sdk.Polyline(path.map(native),options);
      provider==='amap'?map.add(line):map.addOverlay(line);lines.push(line);
    }}
  }
  function fit(rows,results=[]) {
    const points=[...rows.filter(row=>row.point).map(row=>row.point),...results.flatMap(result=>(result.paths || []).flat())];
    if(!points.length)return;
    if(provider==='amap'){const ids=new Set(rows.map(row=>row.id));map.setFitView([...markers.filter(marker=>ids.has(markerIds.get(marker))),...lines],false,[45,45,45,45],16);}
    else map.setViewport?.(points.map(native),{margins:[45,45,45,45]});
  }
  function destroy(){if(destroyed)return;destroyed=true;controller.abort();signal?.removeEventListener('abort',abort);for(const service of tasks){service.clear?.();service.clearResults?.();}tasks.clear();clearOverlays(lines);clearOverlays(markers);map.destroy?.();}
  return {resolve,convert,route,showMarkers,showRoutes,fit,destroy};
}

/** Mount only creates local UI. No SDK or itinerary data leaves the browser until explicit opt-in. */
export function mountTripMap(element,{provider,trip,day,config,request,loadSDK=loadMapSDK,createAdapter=createMapAdapter}={}) {
  const controller=new AbortController();let adapter=null,disposed=false,busy=false,generation=0,rows=waypointsForDay(trip,day),legs=[],scope='ALL',mode='WALK',loaded=false;
  const providerName=provider==='amap'?'高德':'百度';
  element.classList.add('map-dialog');
  const content=element.querySelector('.dialog-content');
  content.innerHTML=`<div class="trip-map-note"><p><b>${providerName}互动地图 · ${e(day.date)}</b></p><p>点击“加载地图与路线”后，将加载${providerName}官方 SDK，并向该地图服务发送此日期的地点名称、城市及真实坐标以解析地点和查询路线。不会获取 GPS，不会改写行程。路线距离与时长是当前查询估算，不是未来出行日期的路况预测，也不保证抵达时间。${trip.dataMode==='DEMO'?'演示行程只按真实地点名称检索，绝不发送保存的 MOCK 坐标；候选位置需要你确认。':''}</p><div data-map-config></div><div class="map-consent-actions"><button type="button" class="primary-btn" data-map-load>加载地图与路线</button><button type="button" data-map-recheck>重新检查配置</button></div></div><div class="trip-map-controls"><label>显示范围<select data-map-scope><option value="ALL">当天全部节点</option><option value="REMAINING">当前及剩余节点</option></select></label><label>路线方式<select data-map-mode><option value="WALK">步行</option><option value="TRANSIT">公交</option><option value="DRIVE">驾车</option></select></label><button type="button" data-map-plan disabled>按当前方式规划路线</button><button type="button" data-map-overview disabled>全部标记 / 路线总览</button></div><p class="trip-map-status" data-map-status role="status" aria-live="polite">地图尚未加载。下方列出此日期全部途经点。</p><div class="trip-map-layout"><div><div class="trip-sdk-map" data-map-canvas aria-label="${providerName}真实地图"><p class="map-placeholder">等待你确认加载真实地图</p></div><div class="map-steps" data-map-steps><h3>路线步骤</h3><p>加载并规划后，选择一段查看步骤。</p></div></div><aside class="trip-map-sidebar"><h3>途经点 <small>灰：已完成 / 绿：当前 / 橙：未来</small></h3><ol class="map-point-list" data-map-points></ol><h3>相邻路段</h3><p class="form-note">首次最多自动查询前 10 段；其余会保留在列表，可逐段查询。已跳过节点只作历史标记，不参与导航；未解析或未确认的保留节点不会被绕过。</p><ol class="map-leg-list" data-map-legs></ol></aside></div>`;
  const q=selector=>content.querySelector(selector);
  const status=message=>{if(!disposed)q('[data-map-status]').textContent=message;};
  const activeRows=()=>visibleWaypoints(rows,scope);
  const listen=(type,fn)=>content.addEventListener(type,fn,{signal:controller.signal});
  function renderConfig(){
    const box=q('[data-map-config]');
    box.innerHTML=config?.available?'<p class="map-config-ready">浏览器地图已配置。尚未发送行程地点信息。若更换了已加载过的浏览器 Key，请完整刷新页面。</p>':`<div class="map-config-missing"><b>地图尚未配置完成</b><p>${e(config?.reason || '缺少浏览器地图配置。')}</p>${config?.missingFields?.length?`<p>请在本地服务配置中填写：${config.missingFields.map(e).join('、')}，并在服务商控制台授权当前站点域名。保存配置后点击“重新检查配置”。</p>`:''}<p>${provider==='amap'?'需要高德 Web 端 JS API 浏览器 Key 与服务端安全代理；安全密钥不会返回浏览器。':'需要百度浏览器端 AK，并启用地点解析和路线规划权限。'}</p></div>`;
    q('[data-map-load]').disabled=!config?.available || busy || loaded;
  }
  function renderPoints(){q('[data-map-points]').innerHTML=activeRows().map(row=>`<li><div class="map-point-heading"><span class="map-point-number" style="background:${row.color}">${row.number}</span><b>${e(row.title)}</b></div><p>${e(statusName(row.status))} · ${e(row.source)}</p>${row.candidate?`<p class="map-candidate">候选：${e(row.candidate.label)}<br>${row.point.lon.toFixed(6)}, ${row.point.lat.toFixed(6)} · ${e(row.candidate.method)}</p><label class="check"><input type="checkbox" data-map-confirm="${row.number}" ${row.confirmed?'checked':''} ${busy?'disabled':''}>确认此名称对应的位置（仅本次地图）</label>`:row.point?`<p>${e(row.point.coordSystem)} · ${row.point.lon.toFixed(6)}, ${row.point.lat.toFixed(6)}</p>`:'<p>位置尚未解析；可填写准确地名或地址后重新检索。</p>'}${row.error?`<p class="map-inline-error">${e(row.error)}</p>`:''}<label class="map-search-name">本次地图检索名称（不修改行程）<input type="text" maxlength="200" data-map-search="${row.number}" value="${e(row.searchDraft ?? row.query)}" ${busy?'disabled':''}></label><button type="button" data-map-resolve="${row.number}" ${!loaded || busy?'disabled':''}>重新检索此地点</button></li>`).join('') || '<li>此范围没有节点。</li>';}
  function renderLegs(){const labels={UNRESOLVED:'位置未解析，禁止跨过该点规划',NEEDS_CONFIRMATION:'候选位置待确认',PENDING:'待查询',DEFERRED:'未自动查询，可点击单独查询',LOADING:'正在查询…',READY:'已返回真实路线',ERROR:'查询失败'};
    q('[data-map-legs]').innerHTML=legs.map((leg,index)=>`<li><button type="button" data-map-leg="${index}" ${!loaded || busy || ['UNRESOLVED','NEEDS_CONFIRMATION'].includes(leg.status)?'disabled':''}><b>${leg.from.number} → ${leg.to.number} · ${e(leg.from.title)} 至 ${e(leg.to.title)}</b><span>${e(labels[leg.status])}${leg.result?` · ${distance(leg.result.distanceMeters)} · ${leg.result.durationSeconds==null?'时长待核实':`${Math.ceil(leg.result.durationSeconds/60)} min`}`:''}</span></button>${leg.error?`<p class="map-inline-error">${e(leg.error)}</p>`:''}</li>`).join('') || '<li>至少需要两个途经点才能查询相邻路线。</li>';}
  function rebuildLegs(){legs=adjacentLegs(activeRows());renderLegs();}
  function setBusy(value){busy=value;content.setAttribute('aria-busy',String(value));for(const selector of ['[data-map-scope]','[data-map-mode]','[data-map-recheck]'])q(selector).disabled=value;q('[data-map-plan]').disabled=value || !loaded;q('[data-map-overview]').disabled=value || !loaded;renderConfig();renderPoints();renderLegs();}
  function overview(){if(!adapter)return;adapter.showMarkers(activeRows());const results=legs.filter(leg=>leg.result).map(leg=>leg.result);adapter.showRoutes(results);adapter.fit(activeRows(),results);q('[data-map-steps]').innerHTML='<h3>路线总览</h3><p>实线仅来自地图服务返回的路段；未返回线路的地点之间不会绘制直线。点击右侧一段查看实际步骤。</p>';}
  function showSteps(leg){adapter.showRoutes([leg.result],true);adapter.fit([leg.from,leg.to],[leg.result]);q('[data-map-steps]').innerHTML=`<h3>${leg.from.number} → ${leg.to.number} · ${MODES[mode]}</h3><p>${e(leg.from.title)} 至 ${e(leg.to.title)} · ${providerName}实时查询结果</p>${leg.result.paths.length?'':'<p class="map-inline-error">服务未提供可绘制的路线轨迹；不绘制推测线路。</p>'}${routeDetailsHTML(leg.result)}`;}
  async function queryLeg(leg,token){
    leg.status='LOADING';renderLegs();
    try{const result=await adapter.route(leg.from.point,leg.to.point,mode);if(disposed || token!==generation)return;leg.result=result;leg.status='READY';leg.error=null;}
    catch(error){if(disposed || token!==generation || error.name==='AbortError')return;leg.status='ERROR';leg.error=error.message;}
    renderLegs();
  }
  async function plan(){if(!loaded || busy)return;const token=++generation;rebuildLegs();setBusy(true);status(`正在按相邻顺序查询${MODES[mode]}路线…`);
    try{for(const leg of legs){if(disposed || token!==generation)return;if(leg.status==='PENDING')await queryLeg(leg,token);}if(disposed)return;overview();const ready=legs.filter(leg=>leg.status==='READY').length,failed=legs.filter(leg=>leg.status==='ERROR').length;status(`已查询 ${ready} 段真实路线${failed?`，${failed} 段失败`:''}。其余路段的未查询或待确认原因见列表。路线仅供本次地图查看，不会自动修改行程。`);}
    finally{if(!disposed)setBusy(false);}
  }
  async function load(){if(busy || loaded || !config?.available)return;const token=++generation;setBusy(true);status('正在加载官方地图 SDK…');
    try{
      const sdk=await loadSDK(provider,config);if(disposed || token!==generation)return;
      q('[data-map-canvas]').replaceChildren();adapter=createAdapter(provider,sdk,q('[data-map-canvas]'),{city:trip.city,signal:controller.signal,preferPOI:true});
      loaded=true;status('正在逐个解析途经点；演示坐标不会发送给地图服务…');
      for(const row of rows){if(disposed || token!==generation)return;
        try{
          if(row.point){try{row.point=await adapter.convert(row.point);row.source='已保存坐标 / 已转换至地图坐标系';}catch(error){if(error.name==='AbortError')throw error;row.point=null;row.confirmed=false;row.requiresConfirmation=true;row.error='保存坐标无法转换，改按名称检索；须确认候选。';}}
          if(!row.point){row.query=row.searchDraft?.trim() || row.query;const found=await adapter.resolve(row.query,row.city);if(disposed)return;row.point={lon:found.lon,lat:found.lat,coordSystem:found.coordSystem};row.candidate=found;row.confirmed=false;row.source='名称检索候选，待人工确认';}
        }catch(error){if(disposed || error.name==='AbortError')return;row.error=error.message;row.point=null;row.confirmed=false;row.source='位置解析失败';}
        if(disposed)return;renderPoints();adapter.showMarkers(activeRows());
      }
      rebuildLegs();overview();status(rows.some(row=>row.candidate && !row.confirmed)?'地图已加载。请逐项核实名称检索候选的位置，勾选确认后点击“按当前方式规划路线”。':'地图已加载，正在准备相邻路线查询。');
    }catch(error){if(!disposed && error.name!=='AbortError'){adapter?.destroy();adapter=null;loaded=false;status(`地图未加载成功：${error.message}。可点击“加载地图与路线”重试。`);}}
    finally{if(!disposed)setBusy(false);}
    if(!disposed && loaded && !activeRows().some(row=>row.status!=='SKIPPED' && row.requiresConfirmation && !row.confirmed))await plan();
  }
  listen('click',event=>{
    const target=event.target.closest('button');if(!target || target.disabled)return;
    if(target.hasAttribute('data-map-load'))load();
    if(target.hasAttribute('data-map-recheck')){(async()=>{setBusy(true);try{config=await request(`/maps/config?provider=${encodeURIComponent(provider)}`);if(!disposed)status(config.available?'配置已就绪，请确认加载地图。':'地图配置仍不完整，请查看上方说明。');}catch(error){status(`读取地图配置失败：${error.message}`);}finally{if(!disposed)setBusy(false);}})();}
    if(target.hasAttribute('data-map-plan'))plan();
    if(target.hasAttribute('data-map-overview'))overview();
    if(target.hasAttribute('data-map-resolve')){const row=rows.find(row=>row.number===Number(target.dataset.mapResolve));if(!row)return;(async()=>{
      const query=(row.searchDraft ?? row.query).trim();if(!query){row.error='请填写准确的地点名称或地址。';renderPoints();return;}
      ++generation;row.query=query;row.point=null;row.candidate=null;row.confirmed=false;row.requiresConfirmation=true;row.error=null;rebuildLegs();overview();setBusy(true);status(`正在重新检索第 ${row.number} 个地点…`);
      try{const found=await adapter.resolve(query,row.city);if(disposed)return;row.point={lon:found.lon,lat:found.lat,coordSystem:found.coordSystem};row.candidate=found;row.source='名称检索候选，待人工确认';status('地点候选已更新，请在地图和清单中核实后确认。');}
      catch(error){if(!disposed && error.name!=='AbortError'){row.error=error.message;row.source='位置解析失败';status('该地点未能解析。请使用更准确的正式地名或地址重试，或关闭地图后编辑行程地点。');}}
      finally{if(!disposed){rebuildLegs();overview();setBusy(false);}}
    })();}
    if(target.hasAttribute('data-map-leg')){const leg=legs[Number(target.dataset.mapLeg)];if(!leg)return;(async()=>{setBusy(true);try{if(!leg.result)await queryLeg(leg,++generation);if(!disposed && leg.result)showSteps(leg);}finally{if(!disposed)setBusy(false);}})();}
  });
  listen('input',event=>{const target=event.target;if(target.hasAttribute('data-map-search')){const row=rows.find(row=>row.number===Number(target.dataset.mapSearch));if(row)row.searchDraft=target.value;}});
  listen('change',event=>{
    const target=event.target;
    if(target.hasAttribute('data-map-confirm')){const row=rows.find(row=>row.number===Number(target.dataset.mapConfirm));if(row){row.confirmed=target.checked;rebuildLegs();overview();}}
    if(target.hasAttribute('data-map-scope')){scope=target.value;rebuildLegs();renderPoints();overview();if(loaded)status('显示范围已切换。点击规划按钮查询当前范围路线。');}
    if(target.hasAttribute('data-map-mode')){mode=target.value;rebuildLegs();overview();if(loaded)status('出行方式已切换。点击规划按钮查询该方式的真实路线。');}
  });
  renderConfig();renderPoints();rebuildLegs();
  return ()=>{if(disposed)return;disposed=true;++generation;controller.abort();adapter?.destroy();adapter=null;element.classList.remove('map-dialog');};
}
