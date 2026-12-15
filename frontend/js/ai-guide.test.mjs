import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGuideStore,guideKey,guideHTML,weatherAdviceHTML,guideToText,mountAIGuide,renderGuideAnnotations,stripExpiredWeather} from './ai-guide.js';

const context={tripId:'trip-a',date:'2026-11-13',version:3};
const result=(overrides={})=>({provider:'DEEPSEEK',model:'test-model',generatedAt:'2026-11-14T03:00:00Z',tripId:'trip-a',date:'2026-11-13',baseVersion:3,dataMode:'DEMO',notice:'仅供参考',weather:{sourceType:'MOCK',temperatureC:24},weatherAdvice:'天气建议',summary:'总体攻略',timeline:[{stopId:'s1',title:'地点一',plannedStartAt:'2026-11-13T05:45:00Z',plannedEndAt:'2026-11-13T07:30:00Z',status:'IN_PROGRESS',advice:'参观建议'}],tips:['带水'],warnings:['演示数据'],...overrides});
test('guide cache identities isolate trip, date and version',()=>{
  assert.notEqual(guideKey(context),guideKey({...context,date:'2026-11-14'}));
  assert.notEqual(guideKey(context),guideKey({...context,version:4}));
  assert.notEqual(guideKey(context),guideKey({...context,tripId:'trip-b'}));
  assert.notEqual(guideKey({...context,accountId:'a'}),guideKey({...context,accountId:'b'}));
  assert.notEqual(guideKey({...context,loadEpoch:1}),guideKey({...context,loadEpoch:2}));
  const store=createGuideStore();store.setContext(context);assert.equal(store.accept(store.capture(),result()),true);
  assert.equal(store.get(context).summary,'总体攻略');store.setContext({...context,version:4});assert.equal(store.get(),null);
});
test('late request cannot publish after changing date, even after switching back',()=>{
  const store=createGuideStore();store.setContext(context);const token=store.capture();
  store.setContext({...context,date:'2026-11-14'});store.setContext(context);
  assert.equal(store.accept(token,result()),false);assert.equal(store.get(),null);
  assert.equal(store.accept(store.capture(),result({tripId:'wrong-trip'})),false);
  const fresh=store.capture();store.clear();assert.equal(store.accept(fresh,result()),false);
});
test('guide HTML escapes model text, labels DEMO and keeps advice distinct from weather facts',()=>{
  const html=guideHTML(result({summary:'<img src=x onerror="x">',weatherAdvice:'</p><script>x</script>',timeline:[{stopId:'x',title:'<b>地点</b>',advice:'<svg onload=x>',plannedStartAt:'2026-11-13T05:45:00Z',plannedEndAt:'2026-11-13T07:30:00Z'}],tips:['<b>tip</b>']}));
  assert.match(html,/&lt;img/);assert.match(html,/&lt;svg/);assert.doesNotMatch(html,/<script>/);assert.match(html,/DEMO/);
  const weather=weatherAdviceHTML(result({weather:{sourceType:'UNKNOWN',temperatureC:null},weatherAdvice:'未知天气不可当作晴天'}));
  assert.match(weather,/未查找到天气/);assert.doesNotMatch(weather,/未知天气不可当作晴天/);assert.doesNotMatch(weather,/24°C/);
  assert.match(guideToText(result()),/总体攻略/);
});
test('real web forecast remains real for a DEMO itinerary and clearly warns about a different weather date',()=>{
  const html=weatherAdviceHTML(result({weather:{sourceType:'WEB_SEARCH',provider:'DEEPSEEK',conditionType:'FORECAST',status:'AVAILABLE',city:'杭州',date:'2026-11-14',temperatureC:null,lowC:14,highC:21,appliesToItineraryDate:false}}));
  assert.match(html,/真实联网查询/);assert.match(html,/DEMO/);assert.match(html,/2026-11-14/);assert.match(html,/所选行程日期不同/);assert.match(html,/预报/);
  assert.doesNotMatch(html,/DEMO 演示天气资料/);assert.doesNotMatch(html,/天气资料未知/);
});
test('missing weather advice is exact and suppresses guessed model weather paragraphs',()=>{
  const html=weatherAdviceHTML(result({weather:null,weatherAdvice:'天气晴朗适合出行（猜测）'}));
  assert.match(html,/未查找到天气/);assert.doesNotMatch(html,/天气晴朗|猜测/);
});
test('server UTC arrival deadlines display as Shanghai facts in guide cards and copied text',()=>{
  const guide=result({timeline:[{stopId:'show',title:'晚间演出',plannedStartAt:'2026-11-13T11:30:00Z',plannedEndAt:'2026-11-13T13:00:00Z',arrivalDeadline:'2026-11-13T11:10:00Z',arrivalBufferMinutes:20,timeLocked:true,status:'PLANNED',advice:'请核实入场要求。'}]});
  const html=guideHTML(guide),copied=guideToText(guide);
  assert.match(html,/到达截止 19:10/);assert.match(html,/到达缓冲 20 分钟/);assert.match(html,/服务器行程事实/);
  assert.match(copied,/到达截止 19:10/);assert.match(copied,/到达缓冲 20 分钟/);
  assert.doesNotMatch(html,/到达截止 11:10/);assert.doesNotMatch(copied,/到达截止 11:10/);
});
test('inline advice binds only matching stop IDs and does not replace raw weather observations',()=>{
  const weather={innerHTML:''},first={dataset:{aiStopId:'s1'},innerHTML:''},second={dataset:{aiStopId:'s2'},innerHTML:''};
  const rawWeather={textContent:'24°C · MOCK'};
  const root={querySelector:selector=>selector==='[data-ai-weather]'?weather:rawWeather,querySelectorAll:()=>[first,second]};
  renderGuideAnnotations(root,result({weatherAdvice:'<b>建议</b>',timeline:[{stopId:'s1',advice:'<script>建议</script>'},{stopId:'absent',advice:'不应出现'}]}));
  assert.equal(rawWeather.textContent,'24°C · MOCK');assert.match(first.innerHTML,/&lt;script&gt;/);assert.equal(second.innerHTML,'');assert.doesNotMatch(weather.innerHTML,/<b>建议<\/b>/);
  renderGuideAnnotations(root,null);assert.equal(first.innerHTML,'');assert.equal(weather.innerHTML,'');
});
function modal(){
  const nodes=new Map(),listeners=[];const node=()=>({innerHTML:'',textContent:'',disabled:false,setAttribute(){},querySelector(){return null;}});
  const content={innerHTML:'',querySelector(selector){if(!nodes.has(selector))nodes.set(selector,node());return nodes.get(selector);},addEventListener(type,callback,options){listeners.push({type,callback,signal:options?.signal});},setAttribute(){}};
  return {element:{querySelector:()=>content},content,nodes,click(attr){const target={disabled:false,closest(){return this;},hasAttribute:name=>name===attr};listeners.filter(item=>item.type==='click'&&!item.signal?.aborted).forEach(item=>item.callback({target}));}};
}
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
// A server with no persisted guide lets generation tests focus on the POST operation.
async function mountWithNoSavedGuide(element,options){
  const request=options.request;
  const dispose=mountAIGuide(element,{...options,request:(path,settings)=>settings?.method==='GET'?Promise.resolve({status:'NOT_GENERATED',result:null}):request(path,settings)});
  await settle();return dispose;
}
test('unconfigured guide is a local explanation without a generation API call',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let calls=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:false,reason:'尚未配置'},request:()=>{calls++;}});
  assert.equal(calls,0);assert.match(ui.content.innerHTML,/DEEPSEEK_API_KEY/);assert.match(ui.content.innerHTML,/\.env/);dispose();
});
test('closing generation aborts request and late response cannot update inline results or cache',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let resolve,signal,published=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:(_,{signal:requestSignal})=>{signal=requestSignal;return new Promise(done=>{resolve=done;});},onResult:()=>{published++;}});
  ui.click('data-guide-generate');dispose();assert.equal(signal.aborted,true);resolve(result());await settle();
  assert.equal(published,0);assert.equal(store.get(),null);
});
test('same-context generated result is cached and reopening does not generate again',async()=>{
  const store=createGuideStore();store.setContext(context);let calls=0;
  const options={context,store,capability:{available:true},request:async()=>{calls++;return result();}};
  const first=modal(),dispose=await mountWithNoSavedGuide(first.element,options);first.click('data-guide-generate');await settle();dispose();
  const second=modal(),disposeSecond=await mountWithNoSavedGuide(second.element,options);assert.equal(calls,1);assert.match(second.content.innerHTML,/缓存/);
  second.click('data-guide-generate');await settle();assert.equal(calls,2);disposeSecond();
});
test('generation captures trip/date/version, suppresses duplicate clicks and rejects a late date response',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let finish,calls=0,published=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:(path,options)=>{
    calls++;assert.equal(path,'/trips/trip-a/days/2026-11-13/ai-guide');assert.deepEqual(options.body,{expectedVersion:3});assert.equal(options.method,'POST');
    return new Promise(resolve=>{finish=resolve;});
  },onResult:()=>{published++;}});
  ui.click('data-guide-generate');ui.click('data-guide-generate');assert.equal(calls,1);
  store.setContext({...context,date:'2026-11-14'});finish(result());await settle();assert.equal(published,0);assert.equal(store.get(),null);assert.match(ui.nodes.get('[data-guide-error]').textContent,/已变化/);dispose();
});
test('generation errors stay visible in Chinese and permit an explicit retry',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let calls=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:async()=>{calls++;if(calls===1)throw Object.assign(new Error('请稍后再试'),{status:429});return result();}});
  ui.click('data-guide-generate');await settle();assert.match(ui.nodes.get('[data-guide-error]').textContent,/稍等一分钟/);assert.equal(store.get(),null);
  assert.equal(ui.nodes.get('[data-guide-generate]').disabled,false);ui.click('data-guide-generate');await settle();assert.equal(calls,2);assert.equal(store.get().summary,'总体攻略');dispose();
});
test('authentication failure gives local replacement instructions without exposing upstream text',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:async()=>{throw Object.assign(new Error('sensitive upstream diagnostic'),{code:'DEEPSEEK_AUTH_FAILED',status:503});}});
  ui.click('data-guide-generate');await settle();const message=ui.nodes.get('[data-guide-error]').textContent;
  assert.match(message,/认证失败/);assert.match(message,/本地 \.env/);assert.match(message,/重试/);assert.doesNotMatch(message,/sensitive/);dispose();
});
test('configuration recheck enables generation after a key is added later',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let generated=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:false},request:async(path)=>{if(path==='/capabilities')return {aiGuide:{available:true}};generated++;return result();}});
  ui.click('data-guide-generate');assert.equal(generated,0);ui.click('data-guide-recheck');await settle();
  assert.equal(ui.nodes.get('[data-guide-generate]').disabled,false);ui.click('data-guide-generate');await settle();assert.equal(generated,1);dispose();
});
test('auto generation starts once on first open and still permits manual retry after failure',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let calls=0,finish;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:()=>{calls++;return new Promise((resolve,reject)=>{finish={resolve,reject};});}});
  assert.equal(calls,1);ui.click('data-guide-generate');assert.equal(calls,1);
  finish.reject(new Error('暂时不可用'));await settle();assert.equal(ui.nodes.get('[data-guide-generate]').disabled,false);
  ui.click('data-guide-generate');assert.equal(calls,2);finish.resolve(result());await settle();dispose();
});
test('auto generation displays matching cache without another model request',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);store.accept(store.capture(),result());let calls=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:()=>{calls++;}});
  assert.equal(calls,0);assert.match(ui.content.innerHTML,/总体攻略/);dispose();
});
test('auto generation never calls the model when DeepSeek is not configured',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let calls=0;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:false},autoGenerate:true,request:()=>{calls++;}});
  assert.equal(calls,0);assert.match(ui.content.innerHTML,/DEEPSEEK_API_KEY/);dispose();
});
test('weather invalidation during deferred AI weather analysis strips pending response before display, cache and onResult',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let finish,published;
  const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:()=>new Promise(resolve=>{finish=resolve;}),onResult:guide=>{published=guide;}});
  ui.click('data-guide-generate');store.dropCache();finish(result({weather:{sourceType:'WEB_SEARCH',status:'AVAILABLE',temperatureC:24},weatherAdvice:'旧天气建议不可恢复'}));await settle();
  assert.equal(published.weather,null);assert.equal(published.weatherAdvice,'');assert.equal(published.weatherInvalidated,true);assert.equal(published.timeline.length,1);assert.equal(store.get().weather,null);assert.equal(store.get().weatherAdvice,'');
  assert.match(ui.nodes.get('[data-guide-result]').innerHTML,/未查找到天气/);assert.doesNotMatch(ui.nodes.get('[data-guide-result]').innerHTML,/旧天气建议不可恢复/);
  ui.click('data-guide-generate');finish(result({generatedAt:new Date().toISOString(),weather:{sourceType:'WEB_SEARCH',status:'AVAILABLE',temperatureC:25},weatherAdvice:'新查询建议'}));await settle();assert.equal(published.weather.temperatureC,25);assert.equal(published.weatherInvalidated,undefined);dispose();
});

test('reopening with a fresh store restores a server guide before any generation',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);const calls=[];let published;
  const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:async(path,options)=>{calls.push({path,options});return {status:'AVAILABLE',result:result({cached:true,weather:null,weatherAdvice:'',weatherInvalidated:true})};},onResult:guide=>{published=guide;}});
  await settle();assert.equal(calls.length,1);assert.equal(calls[0].options.method,'GET');assert.match(calls[0].path,/ai-guide\?expectedVersion=3$/);assert.equal(calls[0].options.body,undefined);assert.equal(published.cached,true);assert.equal(published.weatherInvalidated,true);assert.match(ui.nodes.get('[data-guide-status]').textContent,/不消耗AI生成/);assert.match(ui.nodes.get('[data-guide-result]').innerHTML,/总体攻略/);dispose();
});

test('explicit modal regeneration bypasses persisted generation cache',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);store.accept(store.capture(),result({cached:true}));const calls=[];
  const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},request:async(path,options)=>{calls.push({path,options});return result();}});
  ui.click('data-guide-generate');await settle();assert.deepEqual(calls[0].options.body,{expectedVersion:3,refresh:true});dispose();
});

test('missing persisted modal guide generates once with the default reusable POST contract',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);const calls=[];
  const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:async(path,options)=>{calls.push({path,options});return options.method==='GET'?{status:'NOT_GENERATED',result:null}:result();}});
  await settle();assert.deepEqual(calls.map(call=>call.options.method),['GET','POST']);assert.deepEqual(calls[1].options.body,{expectedVersion:3});assert.equal(store.get().summary,'总体攻略');dispose();
});

test('closing or changing context during guide restore prevents publishing and automatic paid fallback',async()=>{
  for(const close of [true,false]){
    const ui=modal(),store=createGuideStore();store.setContext(context);let finish,signal,published=0;const calls=[];
    const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:(path,options)=>{calls.push({path,options});signal=options.signal;return new Promise(resolve=>{finish=resolve;});},onResult:()=>{published++;}});
    if(close)dispose();else store.setContext({...context,date:'2026-11-14'});
    finish({status:'NOT_GENERATED',result:null});await settle();assert.equal(calls.length,1);assert.equal(published,0);assert.equal(store.get(),null);if(close)assert.equal(signal.aborted,true);dispose();
  }
});

test('saved modal content remains readable without generation configuration or automatic generation',async()=>{
  for(const available of [false,true]){
    const ui=modal(),store=createGuideStore();store.setContext(context);const calls=[];
    const dispose=mountAIGuide(ui.element,{context,store,capability:{available},request:async(path,options)=>{calls.push(options.method);return {status:'AVAILABLE',result:result({weather:null,weatherInvalidated:true})};}});
    await settle();assert.deepEqual(calls,['GET']);assert.equal(store.get().cached,true);assert.match(ui.nodes.get('[data-guide-result]').innerHTML,/已保存的攻略/);assert.equal(ui.nodes.get('[data-guide-generate]').disabled,!available);dispose();
  }
});

test('failed, malformed or mismatched saved reads do not start automatic generation or clear current weather',async()=>{
  for(const saved of [new Error('offline'),{status:'AVAILABLE',result:result({baseVersion:999})},{status:'unexpected'}]){
    const ui=modal(),store=createGuideStore();store.setContext(context);const calls=[];let weatherFailures=0;
    const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,onWeatherFailure:()=>weatherFailures++,request:async(path,options)=>{calls.push(options.method);if(saved instanceof Error)throw saved;return saved;}});
    await settle();assert.deepEqual(calls,['GET']);assert.equal(store.get(),null);assert.equal(weatherFailures,0);assert.equal(ui.nodes.get('[data-guide-error]').hidden,false);assert.equal(ui.nodes.get('[data-guide-generate]').disabled,false);dispose();
  }
});

test('restore cannot publish or fall back after account, trip, version or load changes',async()=>{
  for(const changed of [{accountId:'other'},{tripId:'trip-b'},{version:4},{loadEpoch:2}]){
    const ui=modal(),store=createGuideStore();store.setContext(context);let finish,published=0,calls=0;
    const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,onResult:()=>published++,request:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}});
    store.setContext({...context,...changed});finish({status:'AVAILABLE',result:result()});await settle();assert.equal(published,0);assert.equal(calls,1);assert.equal(store.get(),null);dispose();
  }
});

test('weather invalidation during a saved modal read preserves only static advice',async()=>{
  const ui=modal(),store=createGuideStore();store.setContext(context);let finish,published;
  const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},request:()=>new Promise(resolve=>{finish=resolve;}),onResult:value=>{published=value;}});
  store.dropCache();finish({status:'AVAILABLE',result:result()});await settle();assert.equal(published.weatherInvalidated,true);assert.equal(published.weather,null);assert.equal(published.weatherAdvice,'');assert.equal(published.summary,'总体攻略');dispose();
});

test('guide memory reuse expires real weather after ten minutes without another provider call',async t=>{
  const fetchedAt=new Date().toISOString(),store=createGuideStore();store.setContext(context);
  store.accept(store.capture(),result({weather:{sourceType:'WEB_SEARCH',status:'AVAILABLE',temperatureC:24,fetchedAt},weatherAdvice:'旧天气'}));
  t.mock.method(Date,'now',()=>Date.parse(fetchedAt)+10*60*1000+1);
  assert.equal(store.get().weather,null);assert.equal(store.get().weatherAdvice,'');assert.equal(store.get().weatherInvalidated,true);assert.equal(store.get().summary,'总体攻略');
  const ui=modal();let calls=0,published=0;
  const dispose=mountAIGuide(ui.element,{context,store,capability:{available:true},autoGenerate:true,request:()=>{calls++;},onResult:()=>published++});
  await settle();assert.equal(calls,0);assert.equal(published,0);assert.match(ui.content.innerHTML,/未查找到天气/);dispose();
});

test('weather expiration uses available timestamps and preserves unknown-age or mock fixtures',()=>{
  const now=Date.parse('2026-11-16T00:20:00Z'),old='2026-11-16T00:00:00Z';
  for(const timestamps of [{generatedAt:old},{savedAt:old},{weather:{sourceType:'USER',fetchedAt:old}}]){
    const value={weather:{sourceType:'WEB_SEARCH',temperatureC:24},summary:'保留的静态建议',weatherAdvice:'旧天气',...timestamps};
    assert.equal(stripExpiredWeather(value,now).weather,null);assert.equal(stripExpiredWeather(value,now).summary,value.summary);
  }
  for(const value of [{weather:{sourceType:'WEB_SEARCH',temperatureC:24}},{weather:{sourceType:'MOCK',fetchedAt:old},generatedAt:old},{weather:{sourceType:'USER',temperatureC:24}}])assert.equal(stripExpiredWeather(value,now),value);
  const fresh={weather:{sourceType:'WEB_SEARCH',fetchedAt:'2026-11-16T00:10:00Z'},generatedAt:old};assert.equal(stripExpiredWeather(fresh,now),fresh);
});

test('guide dialog distinguishes timeout errors from incomplete model outputs',async()=>{
  for(const [err,pattern] of [
    [Object.assign(new Error('等待超时'),{status:504,code:'DEEPSEEK_TIMEOUT'}),/生成超时/],
    [Object.assign(new Error('JSON截断'),{status:502,code:'DEEPSEEK_INVALID_RESPONSE'}),/输出不完整/],
  ]){
    const ui=modal(),store=createGuideStore();store.setContext(context);
    const dispose=await mountWithNoSavedGuide(ui.element,{context,store,capability:{available:true},request:async()=>{throw err;}});
    ui.click('data-guide-generate');await settle();
    assert.match(ui.nodes.get('[data-guide-error]').textContent,pattern);
    dispose();
  }
});
