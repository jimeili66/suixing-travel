import {test} from 'node:test';
import assert from 'node:assert/strict';
import {waypointsForDay,visibleWaypoints,adjacentLegs,loadMapSDK,callbackTask,createMapAdapter,normalizeAMapRoute,mountTripMap,routeDetailsHTML} from './maps.js';

const stop=(id,status='PLANNED',place={})=>({id,title:`站点${id}`,status,place:{name:`地点${id}`,...place}});
test('DEMO and MOCK coordinates never become provider inputs',()=>{
  const day={stops:[stop('a','COMPLETED',{lon:120,lat:30,coordSystem:'GCJ02'})]};
  const rows=waypointsForDay({dataMode:'DEMO',city:'杭州'},day);
  assert.equal(rows[0].point,null);assert.equal(rows[0].query,'地点a');assert.equal(rows[0].confirmed,false);
  assert.equal(rows[0].color,'#7b8781');
  assert.equal(waypointsForDay({dataMode:'LIVE'}, {stops:[{...day.stops[0],sourceType:'MOCK'}]})[0].point,null);
});
test('LIVE coordinates require valid range and known coordinate system',()=>{
  const trip={dataMode:'LIVE'};
  const rows=waypointsForDay(trip,{stops:[stop('a','IN_PROGRESS',{lon:120,lat:30,coordSystem:'GCJ02'}),stop('b','PLANNED',{lon:null,lat:30,coordSystem:'GCJ02'}),stop('c','PLANNED',{lon:500,lat:30,coordSystem:'WGS84'}),stop('d','PLANNED',{lon:120,lat:30,coordSystem:'UNKNOWN'})]});
  assert.deepEqual(rows[0].point,{lon:120,lat:30,coordSystem:'GCJ02'});assert.equal(rows[0].confirmed,true);
  assert.ok(rows.slice(1).every(row=>row.point===null && !row.confirmed));
});
test('remaining view keeps original marker numbers and unresolved intermediates block both adjacent legs',()=>{
  const rows=waypointsForDay({dataMode:'LIVE'},{stops:[stop('a','COMPLETED'),stop('b','IN_PROGRESS'),stop('c'),stop('d')]});
  rows[1].point={lon:120,lat:30};rows[1].confirmed=true;rows[3].point={lon:121,lat:31};rows[3].confirmed=true;
  const visible=visibleWaypoints(rows,'REMAINING');
  assert.deepEqual(visible.map(row=>row.number),[2,3,4]);
  const legs=adjacentLegs(visible);
  assert.equal(legs.length,2);assert.equal(legs[0].to.id,'c');assert.equal(legs[1].from.id,'c');
  assert.ok(legs.every(leg=>leg.status==='UNRESOLVED'));
});
test('leg query budget marks remainder explicitly without dropping waypoint rows',()=>{
  const rows=Array.from({length:14},(_,i)=>({id:String(i),number:i+1,point:{lon:120+i/100,lat:30},confirmed:true}));
  const legs=adjacentLegs(rows,10);
  assert.equal(legs.length,13);assert.equal(legs.filter(leg=>leg.status==='PENDING').length,10);assert.equal(legs[12].status,'DEFERRED');
});
test('skipped history stays visible in ALL but is excluded from remaining navigation and route endpoints',()=>{
  const rows=waypointsForDay({dataMode:'LIVE'},{stops:[stop('a','IN_PROGRESS'),stop('b','SKIPPED'),stop('c','PLANNED'),stop('d','PLANNED')]});
  rows.forEach(row=>{row.point={lon:120+row.number/100,lat:30};row.confirmed=true;});
  assert.deepEqual(visibleWaypoints(rows,'ALL').map(row=>row.id),['a','b','c','d']);
  assert.deepEqual(visibleWaypoints(rows,'REMAINING').map(row=>row.id),['a','c','d']);
  assert.deepEqual(adjacentLegs(rows).map(leg=>[leg.from.id,leg.to.id]),[['a','c'],['c','d']]);
  rows[2].point=null;
  assert.ok(adjacentLegs(rows).every(leg=>leg.status==='UNRESOLVED'));
});
test('SDK callback requests reject on cancellation and ignore late success',async()=>{
  const controller=new AbortController();let complete;
  const promise=callbackTask(done=>{complete=done;},{signal:controller.signal,timeoutMs:500});
  controller.abort();complete(null,{fake:'late'});
  await assert.rejects(promise,error=>error.name==='AbortError');
});
test('SDK callback requests reject rather than hang indefinitely',async()=>{
  await assert.rejects(callbackTask(()=>{},{timeoutMs:5,label:'路线查询'}),/超时/);
});
function fakeEnvironment() {
  const scripts=[];const win={location:{origin:'http://127.0.0.1:8001'}};
  const doc={createElement:()=>({remove(){this.removed=true;}}),head:{appendChild(script){scripts.push(script);}}};
  return {win,doc,scripts};
}
test('AMap loader is singleton, official-only and uses private proxy host without securityJsCode',async()=>{
  const {win,doc,scripts}=fakeEnvironment(),config={available:true,browserKey:'test-browser-key',securityProxyPath:'/_AMapService'};
  const first=loadMapSDK('amap',config,{window:win,document:doc,timeoutMs:500});
  const second=loadMapSDK('amap',config,{window:win,document:doc,timeoutMs:500});
  assert.equal(scripts.length,1);const url=new URL(scripts[0].src);
  assert.equal(url.origin,'https://webapi.amap.com');assert.equal(url.searchParams.get('v'),'2.0');
  assert.deepEqual(win._AMapSecurityConfig,{serviceHost:'http://127.0.0.1:8001/_AMapService'});
  win.AMap={plugin:(_,cb)=>cb(),Map:function(){}};win[url.searchParams.get('callback')]();
  assert.equal(await first,win.AMap);assert.equal(await second,win.AMap);
});
test('Baidu uses BMap namespace and failed SDK loads can be retried',async()=>{
  const {win,doc,scripts}=fakeEnvironment(),config={available:true,browserKey:'test-ak'};
  const failed=loadMapSDK('baidu',config,{window:win,document:doc,timeoutMs:500});scripts[0].onerror();await assert.rejects(failed,/加载失败/);
  const retry=loadMapSDK('baidu',config,{window:win,document:doc,timeoutMs:500});const url=new URL(scripts[1].src);
  assert.equal(url.origin,'https://api.map.baidu.com');assert.equal(url.searchParams.get('v'),'4.0');assert.equal(url.searchParams.has('type'),false);
  win.BMap={Map:function(){}};win[url.searchParams.get('callback')]();assert.equal(await retry,win.BMap);
});
test('AMap route normalization keeps returned path fragments and does not invent roads',()=>{
  const route=normalizeAMapRoute({routes:[{distance:420,time:480,steps:[{instruction:'沿路步行',path:[{lng:120,lat:30},{lng:120.1,lat:30.1}]}]}]},'WALK');
  assert.equal(route.distanceMeters,420);assert.equal(route.durationSeconds,480);assert.equal(route.paths.length,1);assert.equal(route.steps[0],'沿路步行');
  const transfer=normalizeAMapRoute({plans:[{segments:[{walking:{steps:[{instruction:'步行至车站',path:[[120,30],[120.01,30.01]]}]},transit:{path:[[121,31],[121.1,31.1]],lines:[{name:'公交1路'}]}}]}]},'TRANSIT');
  assert.equal(transfer.paths.length,2);assert.notDeepEqual(transfer.paths[0].at(-1),transfer.paths[1][0]);
  assert.deepEqual(normalizeAMapRoute({routes:[{steps:[]}]},'DRIVE').paths,[]);
  assert.deepEqual(normalizeAMapRoute({routes:[{steps:[{path:[[120,30],null,[121,31]]}]}]},'WALK').paths,[]);
});
function mockMap(){return {add(){},remove(){},setFitView(){},addOverlay(){},removeOverlay(){},enableScrollWheelZoom(){},centerAndZoom(){},clearOverlays(){},destroy(){}};}
test('opt-in POI lookup prefers an exact city-limited result over geocoder and first fuzzy POI',async()=>{
  let geocodes=0,settings;const sdk={Map:function(){return mockMap();},Geocoder:class{getLocation(name,cb){geocodes++;cb('complete',{geocodes:[{location:{lng:119,lat:30},formattedAddress:'错误的地理编码'}]});}},PlaceSearch:class{constructor(opts){settings=opts;}search(name,cb){cb('complete',{poiList:{pois:[{name:'中国丝绸博物馆分馆',location:{lng:119,lat:30}},{name:'中国丝绸博物馆',address:'西湖区',location:{lng:120.15,lat:30.22}}]}});}clear(){}}};
  const adapter=createMapAdapter('amap',sdk,{}, {city:'杭州',preferPOI:true});
  const result=await adapter.resolve('中国丝绸博物馆');
  assert.equal(result.lon,120.15);assert.equal(geocodes,0);assert.equal(settings.citylimit,true);assert.equal(settings.city,'杭州');assert.match(result.method,/候选/);adapter.destroy();
});
test('POI-first subvenue lookup falls back to the parent venue name without claiming confirmation',async()=>{
  const queries=[];const sdk={Map:function(){return mockMap();},Geocoder:class{getLocation(){throw new Error('POI exists; geocoder must not run');}},PlaceSearch:class{search(name,cb){queries.push(name);cb('complete',{poiList:{pois:name.includes('·')?[]:[{name:'中国丝绸博物馆',location:{lng:120.15,lat:30.22}}]}});}clear(){}}};
  const adapter=createMapAdapter('amap',sdk,{}, {city:'杭州',preferPOI:true});const result=await adapter.resolve('中国丝绸博物馆·锦绣馆');
  assert.deepEqual(queries,['中国丝绸博物馆·锦绣馆','中国丝绸博物馆']);assert.equal(result.label,'中国丝绸博物馆');assert.match(result.method,/候选/);assert.notEqual(result.confirmed,true);adapter.destroy();
});
test('default map lookup retains geocoder-first behavior',async()=>{
  let searchCalls=0;const sdk={Map:function(){return mockMap();},Geocoder:class{getLocation(name,cb){cb('complete',{geocodes:[{location:{lng:120,lat:30},formattedAddress:name}]});}},PlaceSearch:class{search(){searchCalls++;}}};
  const adapter=createMapAdapter('amap',sdk,{}, {city:'杭州'});assert.equal((await adapter.resolve('地址')).method,'名称地理编码');assert.equal(searchCalls,0);adapter.destroy();
});
test('AMap adapter waits for official search callback and reports provider errors',async()=>{
  const sdk={Map:function(){return mockMap();},LngLat:function(lon,lat){this.lng=lon;this.lat=lat;},Walking:class{search(from,to,cb){queueMicrotask(()=>cb('complete',{routes:[{distance:25,time:30,steps:[{instruction:'到达',path:[from,to]}]}]}));}clear(){}}};
  const adapter=createMapAdapter('amap',sdk,{}, {city:'杭州'});
  const route=await adapter.route({lon:120,lat:30},{lon:120.1,lat:30.1},'WALK');assert.equal(route.distanceMeters,25);
  sdk.Walking=class{search(a,b,cb){cb('error',{info:'INVALID_USER_KEY'});}clear(){}};
  await assert.rejects(adapter.route({lon:120,lat:30},{lon:121,lat:31},'WALK'),/INVALID_USER_KEY/);adapter.destroy();
});
test('AMap selected-leg fit uses requested waypoint markers rather than every itinerary marker',()=>{
  let fitted;
  const map=mockMap();map.setFitView=overlays=>{fitted=overlays;};
  const sdk={Map:function(){return map;},LngLat:function(lon,lat){this.lng=lon;this.lat=lat;},Marker:function(options){this.options=options;}};
  const adapter=createMapAdapter('amap',sdk,{}),rows=[1,2,3].map(number=>({id:String(number),number,title:`站${number}`,point:{lon:120+number/100,lat:30},confirmed:true,color:'#0f7a68'}));
  adapter.showMarkers(rows);adapter.fit(rows.slice(1));assert.equal(fitted.length,2);
  assert.deepEqual(fitted.map(marker=>marker.options.title),['2. 站2','3. 站3']);adapter.destroy();
});
test('BMap adapter uses getStatus, getPlan and getPath with text-only steps',async()=>{
  const route={getPath:()=>[{lng:120,lat:30},{lng:121,lat:31}],getNumSteps:()=>1,getStep:()=>({getDescription:html=>{assert.equal(html,false);return '直行至目的地';}})};
  const sdk={Map:function(){return mockMap();},Point:function(lon,lat){this.lng=lon;this.lat=lat;},WalkingRoute:class{constructor(city,opts){this.opts=opts;}getStatus(){return 0;}search(){queueMicrotask(()=>this.opts.onSearchComplete({getPlan:()=>({getDistance:()=>800,getDuration:()=>900,getNumRoutes:()=>1,getRoute:()=>route})}));}clearResults(){}}};
  const adapter=createMapAdapter('baidu',sdk,{}, {city:'杭州'});
  const result=await adapter.route({lon:120,lat:30},{lon:121,lat:31},'WALK');assert.equal(result.distanceMeters,800);assert.equal(result.paths.length,1);assert.equal(result.steps[0],'直行至目的地');adapter.destroy();
});
function transitAdapter(plan){
  const sdk={Map:function(){return mockMap();},Point:function(lon,lat){this.lng=lon;this.lat=lat;},TransitRoute:class{constructor(city,options){this.options=options;}getStatus(){return 0;}search(){queueMicrotask(()=>this.options.onSearchComplete({getPlan:()=>plan}));}clearResults(){}}};
  return createMapAdapter('baidu',sdk,{}, {city:'杭州'});
}
function interleavedTransitPlan(){
  const walking=(description,lon)=>({getPath:()=>[{lng:lon,lat:30},{lng:lon+.001,lat:30}],getNumSteps:()=>1,getStep:()=>({getDescription:html=>{assert.equal(html,false);return description;}})});
  const first=walking('步行至甲站',120),last=walking('步行至目的地',121);
  const bus={title:'公交1路',getPath:()=>[{lng:120.001,lat:30},{lng:121,lat:30}],getGetOnStop:()=>({title:'甲站'}),getGetOffStop:()=>({title:'乙站'})};
  const segments=[first,bus,last];
  return {getNumRoutes:()=>2,getRoute:i=>[first,last][i],getNumLines:()=>1,getLine:()=>bus,getNumTotal:()=>3,getTotal:i=>segments[i],getTotalType:i=>i===1?1:0,getDistance:()=>2500,getDuration:()=>900,getDescription:()=> '步行后乘车，再步行'};
}
test('BMap transit steps follow official interleaved walking-bus-walking traversal',async()=>{
  const adapter=transitAdapter(interleavedTransitPlan());
  const result=await adapter.route({lon:120,lat:30},{lon:121.001,lat:30},'TRANSIT');
  assert.equal(result.stepOrder,'CHRONOLOGICAL');
  assert.deepEqual(result.steps,['步行至甲站','乘坐 公交1路，甲站 上车，乙站 下车','步行至目的地']);
  assert.deepEqual(result.paths.map(path=>path[0].lon),[120,120.001,121]);adapter.destroy();
});
test('BMap transit without ordered traversal exposes labelled groups instead of false navigation order',async()=>{
  const plan=interleavedTransitPlan();delete plan.getNumTotal;delete plan.getTotal;delete plan.getTotalType;
  const adapter=transitAdapter(plan),result=await adapter.route({lon:120,lat:30},{lon:121.001,lat:30},'TRANSIT');
  assert.equal(result.stepOrder,'GROUPED');assert.deepEqual(result.steps,[]);
  assert.deepEqual(result.stepGroups.map(group=>group.label),['步行段资料','乘车段资料']);
  assert.deepEqual(result.stepGroups[0].steps,['步行至甲站','步行至目的地']);
  assert.equal(result.providerSummary,'步行后乘车，再步行');adapter.destroy();
});
test('grouped transit UI explicitly disclaims chronology and does not render a numbered navigation list',()=>{
  const html=routeDetailsHTML({stepOrder:'GROUPED',steps:[],stepGroups:[{label:'步行段资料',steps:['先后待确认<script>']},{label:'乘车段资料',steps:['公交1路']}],providerSummary:'服务商概要'});
  assert.match(html,/不作为逐步导航顺序/);assert.match(html,/步行段资料/);assert.match(html,/乘车段资料/);
  assert.doesNotMatch(html,/<ol>/);assert.match(html,/&lt;script&gt;/);
});
test('LIVE coordinate conversion uses official SDK systems and rejects unavailable converters',async()=>{
  let conversion;
  const amap={Map:function(){return mockMap();},convertFrom:(point,type,cb)=>{conversion={point,type};cb('complete',{locations:[{lng:120.1,lat:30.1}]});}};
  const adapter=createMapAdapter('amap',amap,{});
  assert.deepEqual(await adapter.convert({lon:120,lat:30,coordSystem:'WGS84'}),{lon:120.1,lat:30.1,coordSystem:'GCJ02'});
  assert.equal(conversion.type,'gps');adapter.destroy();
  const baidu={Map:function(){return mockMap();},Point:function(lng,lat){this.lng=lng;this.lat=lat;},Convertor:class{translate(points,from,to,cb){assert.equal(from,3);assert.equal(to,5);cb({status:0,points:[{lng:120.2,lat:30.2}]});}}};
  const bmap=createMapAdapter('baidu',baidu,{});
  assert.deepEqual(await bmap.convert({lon:120,lat:30,coordSystem:'GCJ02'}),{lon:120.2,lat:30.2,coordSystem:'BD09'});
  delete baidu.Convertor;await assert.rejects(bmap.convert({lon:120,lat:30,coordSystem:'GCJ02'}),/转换不可用/);bmap.destroy();
});
function fakeModal(){
  const nodes=new Map(),listeners=new Map();
  const node=()=>({innerHTML:'',textContent:'',disabled:false,setAttribute(){},replaceChildren(){this.innerHTML='';}});
  const content={innerHTML:'',setAttribute(){},querySelector(selector){if(!nodes.has(selector))nodes.set(selector,node());return nodes.get(selector);},addEventListener(type,callback,options){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push({callback,signal:options?.signal});}};
  const classes=new Set();const element={classList:{add:value=>classes.add(value),remove:value=>classes.delete(value)},querySelector:()=>content};
  function dispatch(type,attribute,dataset={},extra={}){const target={dataset,disabled:false,hasAttribute:name=>name===attribute,closest(){return this;},...extra};for(const {callback,signal} of listeners.get(type) || [])if(!signal?.aborted)callback({target});}
  return {element,content,nodes,dispatch,classes};
}
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
test('missing-key map mounts a complete escaped checklist and never loads external SDK',()=>{
  const ui=fakeModal();let sdkCalls=0;
  const dispose=mountTripMap(ui.element,{provider:'amap',trip:{dataMode:'DEMO',city:'杭州'},day:{date:'2026-11-13',stops:[{...stop('a'),title:'<script>user</script>'},stop('b')]},config:{available:false,missingFields:['AMAP_JS_KEY'],reason:'缺少配置'},loadSDK:()=>{sdkCalls++;}});
  assert.equal(sdkCalls,0);assert.equal(ui.nodes.get('[data-map-load]').disabled,true);
  assert.match(ui.nodes.get('[data-map-points]').innerHTML,/&lt;script&gt;user&lt;\/script&gt;/);assert.match(ui.nodes.get('[data-map-points]').innerHTML,/站点b/);
  assert.match(ui.nodes.get('[data-map-config]').innerHTML,/AMAP_JS_KEY/);dispose();assert.equal(ui.classes.has('map-dialog'),false);
});
test('DEMO opt-in resolves only names and route queries wait for explicit candidate confirmation',async()=>{
  const ui=fakeModal(),lookups=[];let sdkCalls=0,routeCalls=0,destroyed=0;
  const adapter={resolve:async(name,city)=>{lookups.push([name,city]);return {lon:120,lat:30,coordSystem:'GCJ02',label:name,method:'检索'};},convert:()=>{throw new Error('MOCK coords must not reach converter');},route:async()=>{routeCalls++;return {paths:[],steps:[],distanceMeters:null,durationSeconds:null};},showMarkers(){},showRoutes(){},fit(){},destroy(){destroyed++;}};
  const dispose=mountTripMap(ui.element,{provider:'amap',trip:{dataMode:'DEMO',city:'杭州'},day:{stops:[stop('a','IN_PROGRESS',{lon:1,lat:2,coordSystem:'GCJ02'}),stop('b')]},config:{available:true,browserKey:'test'},loadSDK:async()=>{sdkCalls++;return {};},createAdapter:()=>adapter});
  assert.equal(sdkCalls,0);ui.dispatch('click','data-map-load');await settle();assert.equal(sdkCalls,1);assert.deepEqual(lookups,[['地点a','杭州'],['地点b','杭州']]);assert.equal(routeCalls,0);
  ui.dispatch('change','data-map-confirm',{mapConfirm:'1'},{checked:true});ui.dispatch('change','data-map-confirm',{mapConfirm:'2'},{checked:true});ui.dispatch('click','data-map-plan');await settle();assert.equal(routeCalls,1);
  ui.dispatch('input','data-map-search',{mapSearch:'2'},{value:'中国丝绸博物馆'});ui.dispatch('click','data-map-resolve',{mapResolve:'2'});await settle();assert.deepEqual(lookups.at(-1),['中国丝绸博物馆','杭州']);assert.match(ui.nodes.get('[data-map-legs]').innerHTML,/候选位置待确认/);
  dispose();dispose();assert.equal(destroyed,1);
});
test('full map dialog opts into the same POI preference as the inline map',async()=>{
  const ui=fakeModal();let adapterOptions;
  const adapter={resolve:async()=>({lon:120.15,lat:30.22,coordSystem:'GCJ02',label:'中国丝绸博物馆',method:'POI 名称候选'}),showMarkers(){},showRoutes(){},fit(){},destroy(){}};
  const dispose=mountTripMap(ui.element,{provider:'amap',trip:{dataMode:'DEMO',city:'杭州'},day:{stops:[stop('a')]},config:{available:true,browserKey:'test'},loadSDK:async()=>({}),createAdapter:(provider,sdk,container,options)=>{adapterOptions=options;return adapter;}});
  ui.dispatch('click','data-map-load');await settle();
  assert.equal(adapterOptions.preferPOI,true);assert.equal(adapterOptions.city,'杭州');assert.match(ui.nodes.get('[data-map-points]').innerHTML,/候选/);dispose();
});
test('closing during SDK loading ignores the late callback and removes modal listeners',async()=>{
  const ui=fakeModal();let loaded,created=0;
  const dispose=mountTripMap(ui.element,{provider:'baidu',trip:{dataMode:'DEMO'},day:{stops:[stop('a')]},config:{available:true,browserKey:'test'},loadSDK:()=>new Promise(resolve=>{loaded=resolve;}),createAdapter:()=>{created++;}});
  ui.dispatch('click','data-map-load');dispose();loaded({});await settle();assert.equal(created,0);
  ui.dispatch('click','data-map-load');assert.equal(created,0);
});
