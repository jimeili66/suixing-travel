import {test} from 'node:test';
import assert from 'node:assert/strict';
let module;
try{module=await import('./time-preview.js');}catch{}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const context={accountId:'a',tripId:'trip',version:1,loadEpoch:1};
const at='2026-11-13T10:00:00+08:00';

test('time input explicitly uses Shanghai timezone and rejects incomplete dates',()=>{
  assert.equal(typeof module?.previewTime,'function');
  assert.equal(module.previewTime('2026-11-13','10:00'),'2026-11-13T10:00:00+08:00');
  assert.throws(()=>module.previewTime('2026-02-30','10:00'));
  assert.throws(()=>module.previewTime('2026-11-13','25:00'));
});

test('schedule preview appears before weather finishes and weather never starts itinerary generation',async()=>{
  assert.equal(typeof module?.createTimePreview,'function');
  const weather=deferred(),calls=[],states=[];
  const dashboard={preview:{at,date:'2026-11-13'},conditions:{weather:null}};
  const controller=module.createTimePreview({getContext:()=>context,onChange:value=>states.push(value),request:async(path,options)=>{
    calls.push({path,...options});return path.endsWith('/weather')?weather.promise:dashboard;
  }});
  const pending=controller.run(at);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(states.at(-1).dashboard,dashboard);assert.equal(states.at(-1).weatherPending,true);
  assert.deepEqual(calls.map(x=>x.path),['/trips/trip/time-preview','/trips/trip/time-preview/weather']);
  assert.deepEqual(calls[0].body,{expectedVersion:1,at});
  weather.resolve({weather:{status:'UNAVAILABLE'}});await pending;
  assert.equal(states.at(-1).dashboard.conditions.weather.status,'UNAVAILABLE');
  assert.equal(states.at(-1).weatherPending,false);
});

test('return to realtime aborts requests and prevents late weather restoring simulation',async()=>{
  assert.equal(typeof module?.createTimePreview,'function');
  const reply=deferred(),states=[];let signal;
  const controller=module.createTimePreview({getContext:()=>context,onChange:value=>states.push(value),request:async(_,options)=>{signal=options.signal;return reply.promise;}});
  const pending=controller.run(at);controller.reset();assert.equal(signal.aborted,true);
  reply.resolve({preview:{at}});await pending;assert.equal(states.at(-1).status,'IDLE');
});

test('account, trip, version and load changes discard pending preview responses',async()=>{
  assert.equal(typeof module?.createTimePreview,'function');
  for(const change of [{accountId:'b'},{tripId:'other'},{version:2},{loadEpoch:2}]){
    let current=context;const reply=deferred(),states=[];
    const controller=module.createTimePreview({getContext:()=>current,onChange:value=>states.push(value),request:()=>reply.promise});
    const pending=controller.run(at);current={...context,...change};reply.resolve({preview:{at}});await pending;
    assert.equal(states.some(value=>value.status==='AVAILABLE'),false);
  }
});

test('weather failure preserves the usable schedule preview with unknown weather',async()=>{
  assert.equal(typeof module?.createTimePreview,'function');
  const states=[];
  const controller=module.createTimePreview({getContext:()=>context,onChange:value=>states.push(value),request:async path=>{
    if(path.endsWith('/weather'))throw new Error('查询超时');return {preview:{at},conditions:{weather:null}};
  }});
  await controller.run(at);
  assert.equal(states.at(-1).status,'AVAILABLE');assert.equal(states.at(-1).weatherPending,false);
  assert.equal(states.at(-1).dashboard.conditions.weather.status,'UNAVAILABLE');
});

test('changing simulation time aborts the old request and never publishes its late result',async()=>{
  const old=deferred(),states=[];let firstSignal;
  const controller=module.createTimePreview({getContext:()=>context,onChange:value=>states.push(value),request:async(path,options)=>{
    if(options.body.at===at){firstSignal=options.signal;return old.promise;}
    return path.endsWith('/weather')?{weather:{status:'UNAVAILABLE'}}:{preview:{at:options.body.at}};
  }});
  const pending=controller.run(at);
  const later='2026-11-13T15:00:00+08:00';await controller.run(later);
  assert.equal(firstSignal.aborted,true);old.resolve({preview:{at}});await pending;
  assert.equal(states.at(-1).dashboard.preview.at,later);
  assert.equal(states.filter(value=>value.status==='AVAILABLE').some(value=>value.dashboard.preview.at===at),false);
});
