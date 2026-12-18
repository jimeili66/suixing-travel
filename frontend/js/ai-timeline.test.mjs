import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAITimeline,timelineResultHTML,timelineStatusHTML,itineraryToText,proposalTimeExpired,waitingStage,failureDetails} from './ai-timeline.js';
const context={accountId:'owner',tripId:'t1',date:'2026-11-15',version:2,loadEpoch:1};
const stop=(id,extra={})=>({id,title:`地点${id}`,kind:'ATTRACTION',status:'PLANNED',sourceType:'AI',plannedStartAt:'2026-11-15T01:00:00Z',plannedEndAt:'2026-11-15T02:00:00Z',durationMinutes:60,minDurationMinutes:30,paidCents:0,estimatedCostCents:null,place:{name:`地点${id}`},...extra});
const proposal=(extra={})=>({tripId:'t1',date:'2026-11-15',baseVersion:2,isProposal:true,proposalId:'proposal-a',provider:'DEEPSEEK',model:'fixture',summary:'今日建议',stops:[stop('a'),stop('b')],legs:[{fromStopId:'a',toStopId:'b',mode:'WALK',durationMinutes:null,distanceMeters:null,bufferMinutes:30}],timeline:[{stopId:'a',advice:'<img src=x>'}],weather:null,...extra});

test('expired live proposals retain advice but cannot be saved as a future schedule',()=>{
  const live=proposal({dataMode:'LIVE'});
  assert.equal(proposalTimeExpired(live,Date.parse('2026-11-15T10:00:00+08:00')),true);
  assert.equal(proposalTimeExpired(live,Date.parse('2026-11-14T10:00:00+08:00')),false);
  assert.equal(proposalTimeExpired({...live,dataMode:'DEMO'}),false);
  const html=timelineResultHTML({...live,timeExpired:true},{trip:{dataMode:'LIVE'},canSave:true});
  assert.match(html,/data-ai-proposal-expired/);assert.match(html,/出发时间已过/);
  assert.match(html,/data-action="ai-itinerary-save"[^>]*disabled/);assert.match(html,/今日建议/);
});
test('proposal uses original timeline cards, remains planned, and exposes no actual-progress controls',()=>{
  const html=timelineResultHTML(proposal({stops:[stop('a',{status:'IN_PROGRESS',actualStartAt:'2026-11-15T01:00:00Z'}),stop('b')]}),{trip:{dataMode:'LIVE'},canSave:true});
  assert.match(html,/class="row/);assert.match(html,/class="transit"/);assert.match(html,/尚未保存/);assert.match(html,/保存到今日行程/);assert.match(html,/计划中/);assert.match(html,/暂按 30 分钟预留/);assert.match(html,/未查到交通时长/);assert.doesNotMatch(html,/票价|已记支付|私人票据|¥/);assert.match(html,/&lt;img/);
  assert.doesNotMatch(html,/data-action="(?:start|complete|edit-stop|ticket)"/);assert.doesNotMatch(html,/class="row now"/);assert.doesNotMatch(html,/已完成/);
});
test('existing-day advice retains actual green progress and locked orange cards without a save button',()=>{
  const html=timelineResultHTML(proposal({isProposal:false,proposalId:null,stops:[stop('a',{status:'IN_PROGRESS',sourceType:'USER'}),stop('b',{timeLocked:true,sourceType:'USER'})]}),{trip:{dataMode:'LIVE'},canSave:true});
  assert.match(html,/row now/);assert.match(html,/row lock/);assert.doesNotMatch(html,/保存到今日行程/);assert.match(html,/今日建议/);
});
test('proposal advice already included in server notes is displayed once',()=>{
  const html=timelineResultHTML(proposal({stops:[stop('a',{notes:'只展示一次的参观建议（AI建议，资料待核实）'})],legs:[],timeline:[{stopId:'a',advice:'只展示一次的参观建议'}]}),{trip:{dataMode:'LIVE'}});
  assert.equal((html.match(/只展示一次的参观建议/g) || []).length,1);
});
test('timeline generation is explicit, cached independently, and saving is a separate versioned mutation',async()=>{
  const calls=[],updates=[];let saved=0;
  const controller=createAITimeline({getContext:()=>context,request:async(path,options)=>{calls.push({path,options});return path.endsWith('/apply')?{trip:{version:3}}:proposal();},onChange:update=>updates.push(update),onSaved:()=>{saved++;}});
  assert.equal(calls.length,0);await controller.run();await controller.run();assert.equal(calls.length,1);assert.equal(calls[0].path,'/trips/t1/days/2026-11-15/ai-itinerary');assert.deepEqual(calls[0].options.body,{expectedVersion:2});
  await controller.save();assert.equal(calls[1].path,'/trips/t1/days/2026-11-15/ai-itinerary/proposal-a/apply');assert.deepEqual(calls[1].options.body,{expectedVersion:2});assert.equal(saved,1);assert.equal(updates.find(update=>update.status==='READY').result.isProposal,true);assert.match(itineraryToText(proposal()),/尚未保存/);
});
test('account/date/version/load changes and cancellation reject late plan responses',async()=>{
  for(const changed of [{accountId:'other'},{date:'2026-11-16'},{version:3},{loadEpoch:2}]){
    let current={...context},finish,published=0;
    const controller=createAITimeline({getContext:()=>current,request:()=>new Promise(resolve=>{finish=resolve;}),onChange:update=>{if(update.status==='READY')published++;}});
    const pending=controller.run();current={...current,...changed};finish(proposal());await pending;assert.equal(published,0);
  }
  let finish,signal,published=0;
  const controller=createAITimeline({getContext:()=>context,request:(_,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});},onChange:update=>{if(update.status==='READY')published++;}});
  const pending=controller.run();controller.invalidate();assert.equal(signal.aborted,true);finish(proposal());await pending;assert.equal(published,0);
});
test('a cached visible proposal cannot leak into another account or be saved after a load epoch change',async()=>{
  let current={...context},calls=0,finish;const updates=[];
  const controller=createAITimeline({getContext:()=>current,request:async()=>{calls++;if(calls===1)return proposal();return new Promise(resolve=>{finish=resolve;});},onChange:update=>updates.push(update)});
  await controller.run();current={...current,loadEpoch:2};assert.equal(controller.getResult(),null);assert.equal(await controller.save(),false);assert.equal(calls,1);
  current={...context,accountId:'other'};const pending=controller.run();assert.equal(updates.at(-1).result,null);finish(proposal());await pending;assert.equal(calls,2);
});
test('a failed save offers a save retry rather than a paid regeneration',()=>{
  const html=timelineStatusHTML({status:'ERROR',operation:'SAVE',message:'保存失败'});
  assert.match(html,/data-action="ai-itinerary-save"/);assert.match(html,/重试保存/);assert.doesNotMatch(html,/ai-itinerary-regenerate/);
});
test('weather invalidation during a deferred itinerary request strips late weather while retaining and caching nodes',async()=>{
  let finish,calls=0;const weatherUpdates=[],updates=[];
  const oldWeather={sourceType:'WEB_SEARCH',status:'AVAILABLE',temperatureC:24};
  const controller=createAITimeline({getContext:()=>context,request:()=>{calls++;return new Promise(resolve=>{finish=resolve;});},onWeather:weather=>weatherUpdates.push(weather),onChange:update=>updates.push(update)});
  const pending=controller.run();controller.clearWeather();finish(proposal({weather:oldWeather,weatherAdvice:'旧的天气建议'}));await pending;
  assert.equal(weatherUpdates.length,0);assert.equal(controller.getResult().weather,null);assert.equal(controller.getResult().weatherAdvice,'');assert.equal(controller.getResult().stops.length,2);assert.equal(controller.getResult().proposalId,'proposal-a');
  await controller.run();assert.equal(calls,1);assert.equal(updates.at(-1).result.weather,null);assert.equal(updates.at(-1).result.weatherAdvice,'');
  const retry=controller.run({force:true});finish(proposal({weather:oldWeather,weatherAdvice:'新查询建议'}));await retry;assert.equal(controller.getResult().weather.temperatureC,24);
});

test('a fresh controller restores a persisted proposal using GET only and can save its original proposal ID',async()=>{
  const calls=[],updates=[],weatherUpdates=[];let saved=false;
  const controller=createAITimeline({getContext:()=>context,request:async(path,options)=>{calls.push({path,options});return options.method==='POST'?{trip:{version:3}}:{status:'AVAILABLE',result:proposal({cached:true,weatherInvalidated:true,weather:null,weatherAdvice:''})};},onChange:update=>updates.push(update),onWeather:value=>weatherUpdates.push(value),onSaved:()=>{saved=true;}});
  assert.equal(await controller.restore(),true);assert.equal(calls.length,1);assert.equal(calls[0].options.method,'GET');assert.match(calls[0].path,/ai-itinerary\?expectedVersion=2$/);assert.equal(calls[0].options.body,undefined);
  assert.equal(controller.getResult().proposalId,'proposal-a');assert.equal(updates.at(-1).cached,true);assert.equal(weatherUpdates.length,0);
  assert.match(timelineResultHTML(controller.getResult()),/已保存的攻略/);
  await controller.save();assert.equal(saved,true);assert.match(calls[1].path,/proposal-a\/apply$/);
});

test('an empty saved day or restore failure never triggers generation or changes current weather',async()=>{
  for(const fail of [false,true]){
    const calls=[],weatherUpdates=[],updates=[];
    const controller=createAITimeline({getContext:()=>context,request:async(path,options)=>{calls.push({path,options});if(fail)throw new Error('offline');return {status:'NOT_GENERATED',result:null};},onChange:update=>updates.push(update),onWeather:value=>weatherUpdates.push(value)});
    assert.equal(await controller.restore(),false);assert.equal(calls.length,1);assert.equal(calls[0].options.method,'GET');assert.equal(controller.getResult(),null);assert.equal(weatherUpdates.length,0);assert.equal(updates.at(-1)?.status==='ERROR',false);
  }
});

test('restore rejects changed account, trip, date, version, load epoch and cancelled responses',async()=>{
  for(const changed of [{accountId:'other'},{tripId:'other'},{date:'2026-11-16'},{version:3},{loadEpoch:2},null]){
    let current={...context},finish,signal;const updates=[];
    const controller=createAITimeline({getContext:()=>current,request:(_path,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});},onChange:update=>updates.push(update)});
    const pending=controller.restore();if(changed)current={...current,...changed};else controller.invalidate();
    finish({status:'AVAILABLE',result:proposal({cached:true})});assert.equal(await pending,false);assert.equal(controller.getResult(),null);assert.equal(updates.some(update=>update.status==='READY'),false);if(!changed)assert.equal(signal.aborted,true);
  }
});

test('only explicit force generation sends refresh and stale cached weather never replaces weather',async()=>{
  const calls=[],weatherUpdates=[];
  const controller=createAITimeline({getContext:()=>context,request:async(path,options)=>{calls.push({path,options});return proposal({cached:true,weatherInvalidated:true});},onWeather:value=>weatherUpdates.push(value)});
  await controller.run();assert.deepEqual(calls[0].options.body,{expectedVersion:2});assert.equal(weatherUpdates.length,0);
  await controller.run({force:true});assert.deepEqual(calls[1].options.body,{expectedVersion:2,refresh:true});assert.equal(weatherUpdates.length,0);
});

test('weather invalidation during saved timeline restore retains proposal without publishing weather',async()=>{
  let finish;const weatherUpdates=[];
  const controller=createAITimeline({getContext:()=>context,request:()=>new Promise(resolve=>{finish=resolve;}),onWeather:value=>weatherUpdates.push(value)});
  const pending=controller.restore();controller.clearWeather();finish({status:'AVAILABLE',result:proposal({weather:{sourceType:'WEB_SEARCH',temperatureC:24},weatherAdvice:'过期天气'})});
  assert.equal(await pending,true);assert.equal(controller.getResult().weatherInvalidated,true);assert.equal(controller.getResult().weather,null);assert.equal(controller.getResult().proposalId,'proposal-a');assert.equal(weatherUpdates.length,0);
});

test('saved timeline results must match their trip, date, version and node shape',async()=>{
  for(const changed of [{tripId:'wrong'},{date:'wrong'},{baseVersion:999},{stops:null},{legs:null}]){
    let published=0;
    const controller=createAITimeline({getContext:()=>context,request:async()=>({status:'AVAILABLE',result:proposal(changed)}),onChange:()=>published++});
    assert.equal(await controller.restore(),false);assert.equal(controller.getResult(),null);assert.equal(published,0);
  }
});

test('timeline memory getters and reuse expire weather without generation or clearing current weather',async t=>{
  const fetchedAt=new Date().toISOString();let now=Date.parse(fetchedAt);
  t.mock.method(Date,'now',()=>now);
  for(const read of ['getResult','run']){
    now=Date.parse(fetchedAt);let calls=0;const weatherUpdates=[],updates=[];
    const controller=createAITimeline({getContext:()=>context,request:async()=>{calls++;return proposal({weather:{sourceType:'WEB_SEARCH',temperatureC:24,fetchedAt},weatherAdvice:'旧天气'});},onWeather:weather=>weatherUpdates.push(weather),onChange:update=>updates.push(update)});
    await controller.run();now+=10*60*1000+1;
    if(read==='run')await controller.run();
    const restored=controller.getResult();assert.equal(restored.weather,null);assert.equal(restored.weatherAdvice,'');assert.equal(restored.weatherInvalidated,true);assert.equal(restored.stops.length,2);assert.equal(calls,1);assert.equal(weatherUpdates.length,1);assert.notEqual(weatherUpdates[0],null);
    if(read==='run'){assert.equal(updates.at(-1).result.cached,true);assert.match(timelineResultHTML(restored),/已保存的攻略/);}
  }
});

test('waiting status progresses across stages, stops immediately on cancel, and rejects late responses',async()=>{
  assert.equal(waitingStage(0,60).stageIndex,1);
  assert.equal(waitingStage(8,60).stageIndex,2);
  assert.equal(waitingStage(25,60).stageIndex,3);
  assert.match(waitingStage(45,60).hint,/60 秒/);

  let fakeNow=1000,finish,signal;
  const updates=[];
  const controller=createAITimeline({
    getContext:()=>context,
    request:(_path,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});},
    onChange:update=>updates.push(update),
    tickMs:15,maxWaitSeconds:60,now:()=>fakeNow,
  });
  const pending=controller.run();
  assert.equal(updates[0].status,'LOADING');
  assert.equal(updates[0].stageIndex,1);
  assert.match(timelineStatusHTML(updates[0]),/data-ai-loading-status="true"/);
  assert.match(timelineStatusHTML(updates[0]),/取消并返回原行程/);

  fakeNow+=10_000;
  await new Promise(resolve=>setTimeout(resolve,40));
  const tickUpdate=updates.find(u=>u.tickOnly && u.stageIndex===2);
  assert.ok(tickUpdate,'expected progressive stage 2 tick update');
  assert.match(tickUpdate.elapsedText,/已等待 10 秒 \/ 上限 60 秒/);

  controller.invalidate();
  assert.equal(signal.aborted,true);
  const countAfterCancel=updates.length;
  fakeNow+=20_000;
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(updates.length,countAfterCancel,'no timer ticks may fire after cancel');

  finish(proposal());
  assert.equal(await pending,false);
  assert.equal(controller.getResult(),null);
  assert.equal(updates.some(u=>u.status==='READY'),false);
});

test('timeout and incomplete output produce distinct user-facing errors and status badges',async()=>{
  const timeoutErr=Object.assign(new Error('AI 攻略生成超时（已达总等待上限），原有行程未变化，请稍后重试。'),{status:504,code:'DEEPSEEK_TIMEOUT'});
  const incompleteErr=Object.assign(new Error('AI 输出不完整（内容被截断或未闭合），原有行程未变化，请重新生成。'),{status:502,code:'AI_ITINERARY_INVALID'});

  assert.equal(failureDetails(timeoutErr).kind,'TIMEOUT');
  assert.equal(failureDetails(incompleteErr).kind,'INCOMPLETE');

  for(const [err,kind,titlePattern,msgPattern] of [
    [timeoutErr,'TIMEOUT',/生成超时/,/超时/],
    [incompleteErr,'INCOMPLETE',/输出不完整/,/输出不完整/],
  ]){
    const updates=[];
    const controller=createAITimeline({
      getContext:()=>context,
      request:async()=>{throw err;},
      onChange:update=>updates.push(update),
      tickMs:0,
    });
    assert.equal(await controller.run(),false);
    const last=updates.at(-1);
    assert.equal(last.status,'ERROR');
    assert.equal(last.errorKind,kind);
    const html=timelineStatusHTML(last);
    assert.match(html,new RegExp(`data-ai-error-kind="${kind}"`));
    assert.match(html,titlePattern);
    assert.match(html,msgPattern);
    assert.match(html,/重试生成/);
    assert.match(html,/返回原行程/);
  }
});

test('immediate retry after cancel sends supersede and ignores any late response from the cancelled request',async()=>{
  const requests=[],resolvers=[],updates=[];
  const controller=createAITimeline({
    getContext:()=>context,
    request:(path,options)=>{
      requests.push({path,options});
      return new Promise(resolve=>{resolvers.push(resolve);});
    },
    onChange:update=>updates.push(update),
    tickMs:0,
  });
  const first=controller.run();
  assert.deepEqual(requests[0].options.body,{expectedVersion:2});
  controller.invalidate();
  assert.equal(requests[0].options.signal.aborted,true);

  const second=controller.run();
  assert.deepEqual(requests[1].options.body,{expectedVersion:2,supersede:true});
  resolvers[1](proposal({proposalId:'proposal-fresh',summary:'FRESH_RETRY_RESULT'}));
  assert.equal(await second,true);
  assert.equal(controller.getResult().summary,'FRESH_RETRY_RESULT');

  // Late response from cancelled first request must never overwrite the fresh retry result.
  resolvers[0](proposal({proposalId:'proposal-old',summary:'OLD_CANCELLED_RESULT'}));
  assert.equal(await first,false);
  assert.equal(controller.getResult().summary,'FRESH_RETRY_RESULT');
  assert.equal(updates.some(u=>u.result?.summary==='OLD_CANCELLED_RESULT'),false);
});

test('saved or non-proposal guides render as a compact collapsed summary bar while unsaved proposals stay expanded',()=>{
  const saved=timelineResultHTML(proposal({isProposal:false,proposalId:null,cached:true,summary:'西湖环湖一日路线',generatedAt:'2026-12-06T13:05:55+00:00'}),{trip:{dataMode:'LIVE'},canSave:true});
  assert.match(saved,/<details class="ai-timeline-summary ai-timeline-compact" data-ai-saved-summary>/);
  assert.doesNotMatch(saved,/<details[^>]*\bopen\b/);
  assert.match(saved,/展开攻略/);
  assert.match(saved,/已保存的攻略/);
  assert.match(saved,/西湖环湖一日路线/);
  assert.match(saved,/复制攻略/);
  assert.match(saved,/重新生成/);
  assert.match(saved,/隐藏攻略/);

  const draft=timelineResultHTML(proposal({isProposal:true,proposalId:'p1',summary:'未保存草稿'}),{trip:{dataMode:'LIVE'},canSave:true});
  assert.match(draft,/<section class="ai-timeline-summary">/);
  assert.doesNotMatch(draft,/data-ai-saved-summary/);
  assert.match(draft,/保存到今日行程/);
});

test('switching days keeps Day 1 AI generation running in background and shows result upon returning',async()=>{
  let current={...context,date:'2026-11-15',loadEpoch:1};
  const resolvers=new Map(),signals=new Map(),updates=[],statusChanges=[];
  const controller=createAITimeline({
    getContext:()=>current,
    request:(path,options)=>{
      const match=path.match(/\/days\/([^/]+)\/ai-itinerary/);
      const d=match[1];
      signals.set(d,options.signal);
      return new Promise(resolve=>{resolvers.set(d,resolve);});
    },
    onChange:update=>updates.push({date:current.date,...update}),
    onDayStatusChange:info=>statusChanges.push(info),
    tickMs:0,
  });

  // Start Day 1 generation
  const day1Pending=controller.run();
  assert.equal(controller.getDayAiStatus('t1','2026-11-15'),'generating');
  assert.equal(signals.get('2026-11-15').aborted,false);

  // Switch to Day 2: Day 1 request must NOT be aborted
  current={...current,date:'2026-11-16',loadEpoch:2};
  assert.equal(signals.get('2026-11-15').aborted,false);
  assert.equal(controller.getDayAiStatus('t1','2026-11-15'),'generating');

  // Day 1 completes while viewing Day 2: must NOT publish onto Day 2 DOM
  const updatesBeforeResolve=updates.length;
  resolvers.get('2026-11-15')(proposal({date:'2026-11-15',summary:'第一天后台完成攻略'}));
  assert.equal(await day1Pending,true);
  assert.equal(updates.length,updatesBeforeResolve);
  assert.equal(controller.getDayAiStatus('t1','2026-11-15'),'ready');
  assert.equal(controller.getResult(),null);

  // Switch back to Day 1 and restore(): Day 1 ready proposal renders immediately without network GET
  current={...current,date:'2026-11-15',loadEpoch:3};
  assert.equal(await controller.restore(),true);
  assert.equal(controller.getResult()?.summary,'第一天后台完成攻略');
  assert.equal(updates.at(-1).status,'READY');
  assert.equal(updates.at(-1).result.summary,'第一天后台完成攻略');
  assert.ok(statusChanges.some(s=>s.date==='2026-11-15' && s.status==='ready'));
});

test('cancelling Day 1 aborts only Day 1 and blocks its late response while Day 2 continues uninterrupted',async()=>{
  let current={...context,date:'2026-11-15',loadEpoch:1};
  const resolvers=new Map(),signals=new Map(),updates=[];
  const controller=createAITimeline({
    getContext:()=>current,
    request:(path,options)=>{
      const d=path.match(/\/days\/([^/]+)\/ai-itinerary/)[1];
      signals.set(d,options.signal);
      return new Promise(resolve=>{resolvers.set(d,resolve);});
    },
    onChange:update=>updates.push(update),
    tickMs:0,
  });

  // Start Day 1 and Day 2 in parallel
  const day1Pending=controller.run();
  const day2Pending=controller.run({targetContext:{...current,date:'2026-11-16'}});
  assert.equal(controller.getDayAiStatus('t1','2026-11-15'),'generating');
  assert.equal(controller.getDayAiStatus('t1','2026-11-16'),'generating');

  // Explicit cancel on Day 1 aborts ONLY Day 1
  controller.invalidate();
  assert.equal(signals.get('2026-11-15').aborted,true);
  assert.equal(signals.get('2026-11-16').aborted,false);
  assert.equal(controller.getDayAiStatus('t1','2026-11-15'),null);
  assert.equal(controller.getDayAiStatus('t1','2026-11-16'),'generating');

  // Late response for cancelled Day 1 is ignored
  resolvers.get('2026-11-15')(proposal({date:'2026-11-15',summary:'已取消的过期响应'}));
  assert.equal(await day1Pending,false);
  assert.equal(controller.getResult(),null);

  // Day 2 completes cleanly
  resolvers.get('2026-11-16')(proposal({date:'2026-11-16',summary:'第二天顺利完成'}));
  assert.equal(await day2Pending,true);
  assert.equal(controller.getDayAiStatus('t1','2026-11-16'),'ready');
});

test('备用路线支持确认与复制并明确来源',()=>{
  const stops=[stop('a',{sourceType:'LOCAL'}),stop('b',{sourceType:'LOCAL'})];
  const result=proposal({provider:'LOCAL',stops,timeline:stops,notice:'需核实'});
  const html=timelineResultHTML(result,{canSave:true});
  assert.match(html,/备用路线/);
  assert.match(html,/ai-itinerary-save/);
  assert.doesNotMatch(html,/DeepSeek AI攻略|AI参观建议/);
  assert.match(itineraryToText(result),/09:00–10:00 地点a/);
});

test('恢复同一天的生成任务后可以接收未结束的响应',async()=>{
  let ctx={...context},finish;
  const ctl=createAITimeline({getContext:()=>ctx,request:()=>new Promise(r=>{finish=r}),tickMs:0});
  const running=ctl.run();
  ctx={...ctx,date:'2026-11-16',loadEpoch:2};
  ctx={...context,loadEpoch:3};
  assert.equal(await ctl.restore(),true);
  finish(proposal());
  assert.equal(await running,true);
  assert.equal(ctl.getResult().proposalId,'proposal-a');
});
test('断网挂起会中止请求并释放任务位置',async()=>{
  let signal,last;
  const ctl=createAITimeline({getContext:()=>context,request:(_,o)=>{signal=o.signal;return new Promise(()=>{})},
    tickMs:0,maxWaitSeconds:0.025,onChange:x=>last=x});
  assert.equal(await ctl.run(),false);
  assert.ok(signal.aborted);
  assert.equal(ctl.isPending(),false);
  assert.equal(last.errorKind,'TIMEOUT');
});
test('保存回执丢失时先核实结果',async()=>{
  let last;
  const ctl=createAITimeline({getContext:()=>context,onChange:x=>last=x,request:async path=>{
    if(path.endsWith('/apply'))throw Object.assign(new Error('offline'),{status:0});
    return proposal();
  }});
  await ctl.run();await ctl.save();
  assert.equal(last.errorKind,'UNCERTAIN');
  assert.match(timelineStatusHTML(last),/刷新行程/);
});
