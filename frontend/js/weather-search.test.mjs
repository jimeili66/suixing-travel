import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWeatherSearch} from './weather-search.js';
const initial={tripId:'trip-a',date:'2026-11-13',version:3,loadEpoch:1};
test('weather search captures version and suppresses repeated clicks while pending',async()=>{
  let finish,calls=0,published=0;const context={...initial};
  const search=createWeatherSearch({getContext:()=>context,request:(path,options)=>{calls++;assert.equal(path,'/trips/trip-a/days/2026-11-13/weather-search');assert.deepEqual(options.body,{expectedVersion:3});assert.equal(options.method,'POST');return new Promise(resolve=>{finish=resolve;});},onResult:()=>{published++;}});
  const first=search.run();await search.run();assert.equal(calls,1);finish({weather:{sourceType:'WEB_SEARCH'}});await first;assert.equal(published,1);
});
test('weather search cannot publish after date/version/load epoch changes or invalidation',async()=>{
  let current={...initial},finish,signal,published=0;
  const search=createWeatherSearch({getContext:()=>current,request:(_,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});},onResult:()=>{published++;}});
  const first=search.run();current={...current,loadEpoch:2};finish({weather:{}});await first;assert.equal(published,0);
  const second=search.run();search.invalidate();assert.equal(signal.aborted,true);finish({weather:{}});await second;assert.equal(published,0);
});
test('each captured itinerary identity field independently blocks stale weather publication',async()=>{
  for(const changed of [{tripId:'trip-b'},{date:'2026-11-14'},{version:4},{loadEpoch:2}]){
    let context={...initial},finish,published=0;
    const search=createWeatherSearch({getContext:()=>context,request:()=>new Promise(resolve=>{finish=resolve;}),onResult:()=>{published++;}});
    const pending=search.run();assert.equal(search.isPending(),true);context={...context,...changed};finish({weather:{}});await pending;
    assert.equal(published,0);assert.equal(search.isPending(),false);
  }
});
test('failed weather lookup reports error and can retry without calling a guide endpoint',async()=>{
  let calls=0,published=0,cleared=0;const states=[];
  const search=createWeatherSearch({getContext:()=>initial,request:async path=>{assert.match(path,/\/weather-search$/);calls++;if(calls===1)throw new Error('联网天气服务暂时不可用');return {conditions:{weather:{sourceType:'WEB_SEARCH'},crowd:{},warnings:[]}};},onResult:conditions=>{if(conditions.weather===null){cleared++;return;}assert.equal(conditions.weather.sourceType,'WEB_SEARCH');published++;},onState:state=>states.push(state)});
  assert.equal(await search.run(),false);assert.equal(states.at(-1).error,true);assert.match(states.at(-1).message,/重试/);assert.equal(search.isPending(),false);
  assert.equal(await search.run(),true);assert.equal(calls,2);assert.equal(published,1);assert.equal(cleared,1);
});
