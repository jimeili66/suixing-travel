import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createInlineMap} from './inline-map.js';

const stop=(id,order,status='PLANNED',extra={})=>({id,order,status,title:`站点${id}`,place:{name:`地点${id}`,lon:10,lat:20,coordSystem:'GCJ02'},...extra});
const trip={id:'t1',dataMode:'DEMO',city:'杭州'};
const day=stops=>({date:'2026-11-16',stops});
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function harness(options={}){
  const nodes=new Map(['.map','[data-inline-map-status]','[data-inline-map-points]','.stamp'].map(selector=>[selector,{innerHTML:'',textContent:''}]));
  const listeners=new Map(),attrs=new Map(),calls={config:[],sdk:[],adapters:[],resolves:[],converts:[],markers:[],fits:[],destroyed:[]};
  const root={querySelector:s=>nodes.get(s),setAttribute:(k,v)=>attrs.set(k,v),addEventListener:(type,fn)=>listeners.set(type,fn)};
  const request=options.request || (async(path,opts)=>{calls.config.push({path,...opts});return {available:true,browserKey:'browser',securityProxyPath:'/_AMapService'};});
  const createAdapter=(provider,sdk,container,settings)=>{
    const index=calls.adapters.length;
    const adapter={
      resolve:async(name,city)=>{calls.resolves.push({index,name,city});return options.resolve?options.resolve(name,city,index):{lon:120+index,lat:30,coordSystem:'GCJ02',label:name};},
      convert:async point=>{calls.converts.push({...point});return {...point,coordSystem:'GCJ02'};},
      showMarkers:rows=>calls.markers.push(rows.map(row=>({...row}))),fit:rows=>calls.fits.push(rows.map(row=>({...row}))),destroy:()=>calls.destroyed.push(index),
    };
    calls.adapters.push({adapter,provider,sdk,container,settings});return adapter;
  };
  const map=createInlineMap({root,request,loadSDK:options.loadSDK || (async(...args)=>{calls.sdk.push(args);return {};}),createAdapter});
  const click=number=>listeners.get('click')?.({target:{closest:selector=>selector==='[data-inline-map-focus]'?{dataset:{inlineMapFocus:String(number)}}:null}});
  return {map,calls,nodes,attrs,click};
}
test('inline map retains itinerary order numbers and escapes names in semantic focus controls',async()=>{
  const h=harness();await h.map.load({accountId:'a',trip,day:day([stop('b',2),stop('a',1,'IN_PROGRESS',{title:'<img src=x onerror=bad>'}),stop('c',3)])});
  assert.deepEqual(h.calls.resolves.map(row=>row.name),['地点a','地点b','地点c']);
  assert.deepEqual(h.calls.markers.at(-1).map(row=>[row.id,row.number]),[['a',1],['b',2],['c',3]]);
  const html=h.nodes.get('[data-inline-map-points]').innerHTML;
  assert.match(html,/<button[^>]+data-inline-map-focus="1"/);assert.match(html,/&lt;img src=x onerror=bad&gt;/);assert.doesNotMatch(html,/<img/);
  assert.ok(h.calls.markers.at(-1).every(row=>!row.confirmed && row.requiresConfirmation));
  assert.match(html,/候选位置/);h.click(2);assert.deepEqual(h.calls.fits.at(-1).map(row=>row.number),[2]);
});
test('empty day and signed-out state perform no SDK or configuration request',async()=>{
  const h=harness();await h.map.load({accountId:'a',trip,day:day([])});assert.match(h.nodes.get('[data-inline-map-status]').textContent,/暂无|没有/);
  await h.map.load({accountId:null,trip,day:day([stop('a',1)])});assert.equal(h.calls.config.length,0);assert.equal(h.calls.sdk.length,0);assert.equal(h.calls.resolves.length,0);
});
test('switching from a loaded map to an empty day destroys map and clears canvas remnants',async()=>{
  const h=harness();await h.map.load({accountId:'a',trip,day:day([stop('a',1)])});
  h.nodes.get('.map').textContent='旧地图残留';
  await h.map.load({accountId:'a',trip,day:{date:'2026-11-17',stops:[]}});
  assert.deepEqual(h.calls.destroyed,[0]);assert.doesNotMatch(h.nodes.get('.map').textContent,/旧地图/);assert.match(h.nodes.get('.map').textContent,/暂无|没有/);
});
test('DEMO and MOCK coordinates never reach provider conversion while LIVE points do',async()=>{
  const h=harness();await h.map.load({accountId:'a',trip,day:day([stop('a',1)])});
  await h.map.load({accountId:'a',trip:{...trip,dataMode:'LIVE'},day:day([stop('b',1,'PLANNED',{sourceType:'MOCK'}),stop('c',2)])});
  assert.deepEqual(h.calls.converts,[{lon:10,lat:20,coordSystem:'GCJ02'}]);assert.deepEqual(h.calls.resolves.map(row=>row.name),['地点a','地点b']);
  assert.equal(h.calls.markers.at(-1)[1].confirmed,true);
});
test('late config reply after date switch cannot create an old adapter',async()=>{
  const first=deferred();let count=0;const signals=[];
  const h=harness({request:async(path,{signal})=>{signals.push(signal);return ++count===1?first.promise:{available:true};}});
  const old=h.map.load({accountId:'a',trip,day:day([stop('a',1)])});
  await h.map.load({accountId:'a',trip,day:{...day([stop('b',1)]),date:'2026-11-17'}});
  assert.equal(signals[0].aborted,true);first.resolve({available:true});await old;
  assert.equal(h.calls.adapters.length,1);assert.deepEqual(h.calls.resolves.map(row=>row.name),['地点b']);
});
test('invalidating during SDK loading ignores its late reply and leaves a safe placeholder',async()=>{
  const pending=deferred(),h=harness({loadSDK:()=>pending.promise});
  const loading=h.map.load({accountId:'a',trip,day:day([stop('a',1)])});await settle();
  h.map.invalidate();pending.resolve({});await loading;
  assert.equal(h.calls.adapters.length,0);assert.equal(h.calls.resolves.length,0);assert.match(h.nodes.get('.map').textContent,/等待/);
});
test('late name reply after account switch never paints or caches an old result',async()=>{
  const waiting=deferred();const h=harness({resolve:(name,city,index)=>index===0?waiting.promise:{lon:121,lat:31,coordSystem:'GCJ02',label:'新账户候选'}});
  const old=h.map.load({accountId:'a',trip,day:day([stop('a',1)])});await settle();
  await h.map.load({accountId:'b',trip,day:day([stop('a',1)])});
  assert.deepEqual(h.calls.destroyed,[0]);const paintCount=h.calls.markers.length;
  waiting.resolve({lon:122,lat:32,coordSystem:'GCJ02',label:'过期候选'});await old;
  assert.equal(h.calls.markers.length,paintCount);assert.doesNotMatch(h.nodes.get('[data-inline-map-points]').innerHTML,/过期候选/);
  h.map.invalidate();assert.deepEqual(h.calls.destroyed,[0,1]);
});
test('same geometry reuses map and name results; progress repaints only on a changed status',async()=>{
  const h=harness(),stops=[stop('a',1),stop('b',2)];await h.map.load({accountId:'a',trip,day:day(stops)});
  const paints=h.calls.markers.length,fits=h.calls.fits.length;
  h.map.updateProgress(stops);await h.map.load({accountId:'a',trip:{...trip},day:day(stops.map(s=>({...s})))});
  assert.equal(h.calls.markers.length,paints);assert.equal(h.calls.adapters.length,1);assert.equal(h.calls.resolves.length,2);
  h.map.updateProgress([{...stops[0],status:'COMPLETED',clockAligned:true},stops[1]]);
  assert.equal(h.calls.markers.length,paints+1);assert.equal(h.calls.fits.length,fits);assert.equal(h.calls.resolves.length,2);
  assert.deepEqual(h.calls.markers.at(-1).map(row=>[row.number,row.status,row.color]),[[1,'COMPLETED','#7b8781'],[2,'PLANNED','#c47a35']]);
  assert.match(h.nodes.get('[data-inline-map-points]').innerHTML,/已过时段/);
});
test('clock label updates alone do not recreate SDK markers or refit bounds',async()=>{
  const h=harness(),stops=[stop('a',1)];await h.map.load({accountId:'a',trip,day:day(stops)});
  const paints=h.calls.markers.length,fits=h.calls.fits.length;
  h.map.updateProgress([{...stops[0],clockAligned:true}]);
  assert.match(h.nodes.get('[data-inline-map-points]').innerHTML,/待到时段/);
  assert.equal(h.calls.markers.length,paints);assert.equal(h.calls.fits.length,fits);
});
test('unlocated points keep their numbered position and same geometry can retry failures',async()=>{
  let attempts=0;const h=harness({resolve:name=>{if(name==='地点a' && ++attempts===1)throw new Error('暂时不可用');return {lon:120,lat:30,coordSystem:'GCJ02',label:name};}});
  const input={accountId:'a',trip,day:day([stop('a',1),stop('b',2)])};await h.map.load(input);
  assert.equal(h.calls.markers.at(-1)[0].point,null);assert.equal(h.calls.markers.at(-1)[1].number,2);
  assert.match(h.nodes.get('[data-inline-map-points]').innerHTML,/未定位/);
  await h.map.load(input);assert.equal(h.calls.resolves.filter(row=>row.name==='地点a').length,2);assert.equal(h.calls.resolves.filter(row=>row.name==='地点b').length,1);
  assert.ok(h.calls.markers.at(-1).every(row=>row.point));
});
test('configuration and SDK errors are visible and retryable',async()=>{
  let tries=0;const h=harness({loadSDK:async()=>{if(++tries===1)throw new Error('地图加载失败');return {};}}),input={accountId:'a',trip,day:day([stop('a',1)])};
  await h.map.load(input);assert.match(h.nodes.get('[data-inline-map-status]').textContent,/地图加载失败/);
  assert.match(h.nodes.get('.map').textContent,/未加载|暂不可用/);
  await h.map.load(input);assert.equal(tries,2);assert.equal(h.calls.resolves.length,1);
});

test('map focuses the correct persisted ID and keeps the selected label',async()=>{
  const h=harness();await h.map.load({accountId:'a',trip,day:day([stop('b',2),stop('a',1)])});
  assert.equal(await h.map.focusStop('b'),'focused');
  assert.deepEqual(h.calls.fits.at(-1).map(row=>[row.id,row.number]),[['b',2]]);
  h.map.updateProgress([stop('a',1),stop('b',2,'COMPLETED')]);
  assert.match(h.nodes.get('[data-inline-map-points]').innerHTML,/data-inline-map-focus="2" aria-current="true"/);
  assert.equal(await h.map.focusStop('absent'),'stale');
});
test('early map focus keeps the newest click; a date switch invalidates queued focus',async()=>{
  const ready=deferred(),h=harness({loadSDK:()=>ready.promise});
  const loading=h.map.load({accountId:'a',trip,day:day([stop('a',1),stop('b',2)])});
  const first=h.map.focusStop('a'),second=h.map.focusStop('b');
  ready.resolve({});await loading;
  assert.equal(await first,'stale');assert.equal(await second,'focused');
  assert.deepEqual(h.calls.fits.map(rows=>rows.map(row=>row.id)),[['a','b'],['b']]);
  const config=deferred();let tries=0;
  const switched=harness({request:()=>++tries===1?config.promise:Promise.resolve({available:true})});
  const old=switched.map.load({accountId:'a',trip,day:day([stop('a',1)])});
  const oldFocus=switched.map.focusStop('a');
  await switched.map.load({accountId:'a',trip,day:{date:'2026-11-17',stops:[stop('a',1),stop('c',2)]}});
  config.resolve({available:true});await old;
  assert.equal(await oldFocus,'stale');
  assert.deepEqual(switched.calls.fits.map(rows=>rows.map(row=>row.id)),[['a','c']]);
});
test('map does not focus another point when the selected location or map is unavailable',async()=>{
  const h=harness({resolve:name=>{if(name==='地点b')throw new Error('未定位');return {lon:120,lat:30,coordSystem:'GCJ02'};}});
  await h.map.load({accountId:'a',trip,day:day([stop('a',1),stop('b',2)])});
  const count=h.calls.fits.length;
  assert.equal(await h.map.focusStop('b'),'unlocated');assert.equal(h.calls.fits.length,count);
  const failed=harness({request:async()=>({available:false})});
  await failed.map.load({accountId:'a',trip,day:day([stop('a',1)])});
  assert.equal(await failed.map.focusStop('a'),'unavailable');assert.equal(failed.calls.fits.length,0);
});
