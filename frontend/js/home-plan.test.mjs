import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startHomePlan} from './home-plan.js';
import {createAITimeline} from './ai-timeline.js';

const date='2030-01-01';
const trip={role:'OWNER',days:[{date,stops:[]},{date:'2030-01-02',stops:[]}]};
const base={trip,date,current:()=>true,validTime:()=>true,reveal:()=>{},restore:Promise.resolve(false)};
test('home waits for restore then requests only the displayed day without forcing refresh',async()=>{
  const calls=[],updates=[];
  const timeline=createAITimeline({getContext:()=>({tripId:'t',accountId:'u',version:1,loadEpoch:1,date}),
    tickMs:0,onChange:u=>updates.push(u.status),request:async(url,opts)=>{
      calls.push([opts.method,url,opts.body]);
      if(opts.method==='GET')return {status:'MISSING'};
      return {tripId:'t',date,baseVersion:1,isProposal:true,stops:[{title:'西湖'}],legs:[]};
    }});
  const restore=timeline.restore();
  await startHomePlan({...base,timeline,restore});
  assert.deepEqual(calls.map(c=>c[0]),['GET','POST']);
  assert.equal(calls[1][1],'/trips/t/days/2030-01-01/ai-itinerary');
  assert.deepEqual(calls[1][2],{expectedVersion:1});
  assert.ok(updates.includes('LOADING'));
  assert.ok(updates.includes('READY'));
});
test('saved, busy, populated, expired and stale plans are not regenerated',async()=>{
  const timeline={isPending:()=>false,getResult:()=>null,run:()=>assert.fail('unexpected generation')};
  for(const changes of [{restore:Promise.resolve(true)},{current:()=>false},{validTime:()=>false},
    {timeline:{...timeline,isPending:()=>true}},{timeline:{...timeline,getResult:()=>({})}},
    {trip:{...trip,days:[{date,stops:[{}]}]}},{trip:{...trip,role:'VIEWER'}},{trip:{...trip,status:'ARCHIVED'}}])
    assert.equal(await startHomePlan({...base,timeline,...changes}),false);
});

