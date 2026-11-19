import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTravelTimes,needsTravelTimes} from './travel-times.js';

const context=()=>({accountId:'a',tripId:'t',date:'2030-01-01',version:2,loadEpoch:1,scope:'LIVE'});
test('missing adjacent pairs and expired supplier times trigger lookup, fresh and user times reuse',()=>{
  const stops=[{id:'a',status:'PLANNED'},{id:'b',status:'PLANNED'}],now=Date.parse('2026-11-18T09:00:00+08:00');
  const leg={fromStopId:'a',toStopId:'b',mode:'WALK',durationMinutes:12,sourceType:'PROVIDER',fetchedAt:'2026-11-18T08:00:00+08:00'};
  assert.equal(needsTravelTimes(stops,[leg],now),false);
  assert.equal(needsTravelTimes(stops,[{...leg,fetchedAt:'2000-01-01T00:00:00Z'}],now),true);
  assert.equal(needsTravelTimes(stops,[{...leg,fromStopId:'other'}],now),true);
  assert.equal(needsTravelTimes(stops,[{...leg,fetchedAt:null,sourceType:'USER'}],now),false);
  assert.equal(needsTravelTimes(stops,[{...leg,fetchedAt:'2027-01-01T00:00:00Z'}],now),true);
});
test('travel results are read-only, matched and duplicate pending clicks are suppressed',async()=>{
  let finish,calls=0;const results=[];
  const controller=createTravelTimes({getContext:context,request:(path,options)=>{
    calls++;assert.match(path,/travel-times$/);assert.deepEqual(options.body,{expectedVersion:2});
    return new Promise(resolve=>{finish=resolve;});},onResult:result=>results.push(result)});
  const pending=controller.run();assert.equal(await controller.run(),false);
  finish({tripId:'t',date:'2030-01-01',baseVersion:2,legs:[{durationMinutes:12}]});
  assert.equal(await pending,true);assert.equal(calls,1);assert.equal(results[0].legs[0].durationMinutes,12);
});
test('changed account, trip, date, version, epoch or preview cannot publish stale travel results',async()=>{
  for(const field of Object.keys(context())){
    let current=context(),finish;const results=[];
    const controller=createTravelTimes({getContext:()=>current,request:()=>new Promise(resolve=>{finish=resolve;}),onResult:r=>results.push(r)});
    const pending=controller.run();current={...current,[field]:'changed'};
    finish({tripId:'t',date:'2030-01-01',baseVersion:2,legs:[]});
    assert.equal(await pending,false);assert.equal(results.length,0);
  }
});
test('mismatched responses and aborted requests never publish',async()=>{
  let called=0;
  const controller=createTravelTimes({getContext:context,request:async()=>({tripId:'other',date:'2030-01-01',baseVersion:2,legs:[]}),onResult:()=>called++});
  assert.equal(await controller.run(),false);assert.equal(called,0);
  let finish;
  const aborted=createTravelTimes({getContext:context,request:()=>new Promise(resolve=>{finish=resolve;}),onResult:()=>called++});
  const pending=aborted.run();aborted.invalidate();finish({tripId:'t',date:'2030-01-01',baseVersion:2,legs:[]});
  assert.equal(await pending,false);assert.equal(called,0);
});

test('weather redraws reuse the same travel result without another route request',async()=>{
  let calls=0,updates=0;
  const controller=createTravelTimes({getContext:context,request:async()=>{calls++;return {tripId:'t',date:'2030-01-01',baseVersion:2,legs:[]};},onResult:()=>updates++});
  await controller.run();await controller.run();
  assert.equal(calls,1);assert.equal(updates,2);
});
