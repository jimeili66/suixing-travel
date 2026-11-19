import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlaceIntroduction,placeIntroductionHTML,safePlaceSourceURL,mountPlaceIntroduction} from './place-introduction.js';
const context={accountId:'owner',tripId:'trip/a',stopId:'stop/a',date:'2026-11-15',version:3,loadEpoch:1,placeName:'选中的地点',city:'杭州'};
const result=(extra={})=>({status:'AVAILABLE',tripId:context.tripId,stopId:context.stopId,baseVersion:3,city:'杭州',placeName:'选中的地点',generatedAt:'2026-11-15T01:00:00Z',cached:false,summary:'资料概述',highlights:['亮点'],visitTips:['请核实开放时间'],sources:[{title:'资料',url:'https://example.com/info'}],notice:'AI整理，请以官方信息为准',...extra});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('introduction loads only on demand with encoded persisted IDs, version, abort signal, and repeated click protection',async()=>{
  const pending=deferred(),calls=[],updates=[];
  const controller=createPlaceIntroduction({getContext:()=>context,request:(path,options)=>{calls.push({path,options});return pending.promise;},onChange:state=>updates.push(state)});
  assert.equal(calls.length,0);const loading=controller.run();assert.equal(updates.at(-1).status,'LOADING');
  await controller.run();assert.equal(calls.length,1);assert.equal(calls[0].path,'/trips/trip%2Fa/stops/stop%2Fa/introduction');
  assert.deepEqual(calls[0].options.body,{expectedVersion:3});assert.equal(calls[0].options.method,'POST');assert.ok(calls[0].options.signal instanceof AbortSignal);
  pending.resolve(result());assert.equal(await loading,true);assert.equal(updates.at(-1).status,'AVAILABLE');
});
test('manual retry explicitly refreshes a cached missing introduction',async()=>{
  const calls=[];const controller=createPlaceIntroduction({getContext:()=>context,request:async(_,options)=>{calls.push(options.body);return result({status:'NOT_FOUND',reason:'无资料'});}});
  await controller.run();await controller.run({refresh:true});
  assert.deepEqual(calls,[{expectedVersion:3},{expectedVersion:3,refresh:true}]);
});
test('stalled lookup times out visibly, aborts the request and can retry without accepting late results',async()=>{
  const old=deferred(),updates=[];let calls=0,signal;
  const controller=createPlaceIntroduction({getContext:()=>context,timeoutMs:15,request:(_,options)=>{signal=options.signal;return ++calls===1?old.promise:Promise.resolve(result({summary:'重试后资料'}));},onChange:update=>updates.push(update)});
  assert.equal(await controller.run(),false);assert.equal(signal.aborted,true);assert.equal(updates.at(-1).status,'ERROR');assert.match(updates.at(-1).message,/超时/);
  assert.equal(await controller.run({refresh:true}),true);old.resolve(result({summary:'过时资料'}));await old.promise;await Promise.resolve();assert.equal(updates.at(-1).result.summary,'重试后资料');
});
test('each account/trip/date/stop/version/load epoch change and logout suppresses late success and failure',async()=>{
  for(const changed of [{accountId:'other'},{tripId:'b'},{stopId:'b'},{date:'2026-11-16'},{version:4},{loadEpoch:2},null]){
    for(const fails of [false,true]){
      let current={...context};const pending=deferred(),updates=[];
      const controller=createPlaceIntroduction({getContext:()=>current,request:()=>pending.promise,onChange:state=>updates.push(state)});
      const loading=controller.run();current=changed?{...current,...changed}:null;
      if(fails)pending.reject(new Error('迟到错误'));else pending.resolve(result());
      assert.equal(await loading,false);assert.deepEqual(updates.map(update=>update.status),['LOADING']);
    }
  }
});
test('close or switch aborts the old request and an old place cannot overwrite the next place',async()=>{
  let current={...context};const requests=[],updates=[];
  const controller=createPlaceIntroduction({getContext:()=>current,request:(_,options)=>{const task=deferred();requests.push({...task,signal:options.signal});return task.promise;},onChange:update=>updates.push(update)});
  const old=controller.run();controller.invalidate();assert.equal(requests[0].signal.aborted,true);
  current={...current,stopId:'next'};const next=controller.run();requests[1].resolve(result({stopId:'next',summary:'新地点'}));await next;
  requests[0].resolve(result());await old;assert.equal(updates.at(-1).result.summary,'新地点');
});
test('NOT_FOUND is explicit, malformed identity is rejected, sanitized failures can retry',async()=>{
  for(const payload of [result({status:'NOT_FOUND',summary:'',highlights:[],visitTips:[],sources:[],reason:'未找到可核验资料'}),result({tripId:'wrong'})]){
    const updates=[];const controller=createPlaceIntroduction({getContext:()=>context,request:async()=>payload,onChange:update=>updates.push(update)});
    await controller.run();assert.equal(updates.at(-1).status,payload.status==='NOT_FOUND'?'NOT_FOUND':'ERROR');
  }
  for(const status of [401,409,429,503,504]){
    let calls=0,unauthorized=0;const updates=[];
    const controller=createPlaceIntroduction({getContext:()=>context,request:async()=>{if(++calls===1)throw Object.assign(new Error('查询暂不可用'),{status});return result();},onChange:update=>updates.push(update),onUnauthorized:()=>unauthorized++});
    assert.equal(await controller.run(),false);assert.equal(updates.at(-1).status,'ERROR');assert.match(placeIntroductionHTML(updates.at(-1)),/data-place-retry/);
    assert.equal(unauthorized,status===401?1:0);assert.equal(await controller.run(),true);
  }
});
test('sources permit public HTTPS names and reject unsafe schemes, credentials, ports, IP and local hosts',()=>{
  assert.equal(safePlaceSourceURL('https://www.hangzhou.gov.cn:443/info'),'https://www.hangzhou.gov.cn/info');
  for(const url of ['//example.com','http://example.com','javascript:alert(1)','https://user:secret@example.com','https://example.com:444','https://127.0.0.1','https://2130706433','https://0x7f000001','https://[::1]','https://10.0.0.1','https://localhost','https://x.local','https://x.internal','https://x.localhost','https://x.home.arpa','https://metadata.google.internal','https://example.com.','https://private.lan','https://x.test','https://x.invalid'])assert.equal(safePlaceSourceURL(url),null,url);
});
test('common private network DNS suffixes are never shown as public citations',()=>{
  for(const host of ['office.localdomain','wiki.intranet','server.private','travel.corp'])assert.equal(safePlaceSourceURL(`https://${host}/info`),null,host);
});
test('dialog output keeps the selected name, distinguishes all states, and escapes every dynamic value',()=>{
  const dirty='<img src=x onerror="bad()">';
  const loading=placeIntroductionHTML({status:'LOADING',context:{...context,placeName:dirty}});
  assert.match(loading,/正在联网查询地点介绍/);assert.match(loading,/role="status"/);assert.match(loading,/&lt;img/);assert.doesNotMatch(loading,/<img/);
  const html=placeIntroductionHTML({status:'AVAILABLE',context,result:result({summary:dirty,highlights:[dirty],visitTips:[dirty],notice:dirty,sources:[{title:dirty,url:'https://example.com/?x="bad"'},{title:'拒绝链接',url:'javascript:alert(1)'}]})});
  for(const section of ['地点简介','值得看看','到访提醒','资料来源','AI整理','查询时间','北京时间'])assert.match(html,new RegExp(section));
  assert.match(html,/rel="noopener noreferrer"/);assert.doesNotMatch(html,/<img|javascript:|拒绝链接/);assert.match(html,/&lt;img/);
  const unavailable=placeIntroductionHTML({status:'NOT_FOUND',context,result:result({status:'NOT_FOUND',reason:'未找到资料'})});
  assert.match(unavailable,/未找到资料/);assert.match(unavailable,/data-place-retry/);assert.doesNotMatch(unavailable,/资料概述/);
  const error=placeIntroductionHTML({status:'ERROR',context,message:dirty});assert.match(error,/role="alert"/);assert.match(error,/&lt;img/);
});
test('mount starts one lookup and disposal aborts, removes retry handler, and prevents late rendering',async()=>{
  const pending=deferred(),listeners=new Map(),body={innerHTML:'',setAttribute(){}};let signal,calls=0;
  const element={querySelector:()=>body,addEventListener:(type,handler)=>listeners.set(type,handler),removeEventListener:(type,handler)=>{if(listeners.get(type)===handler)listeners.delete(type);}};
  const dispose=mountPlaceIntroduction(element,{getContext:()=>context,request:(_,options)=>{calls++;signal=options.signal;return pending.promise;}});
  assert.equal(calls,1);assert.match(body.innerHTML,/正在联网查询/);const initial=body.innerHTML;
  dispose();assert.equal(signal.aborted,true);assert.equal(listeners.size,0);pending.resolve(result());await pending.promise;await Promise.resolve();assert.equal(body.innerHTML,initial);
});
test('the dialog retry button refreshes negative cache instead of reopening the cached missing result',async()=>{
  const listeners=new Map(),calls=[],body={innerHTML:'',setAttribute(){}};
  const element={querySelector:()=>body,addEventListener:(type,handler)=>listeners.set(type,handler),removeEventListener:type=>listeners.delete(type)};
  const dispose=mountPlaceIntroduction(element,{getContext:()=>context,request:async(_,options)=>{calls.push(options.body);return calls.length===1?result({status:'NOT_FOUND',reason:'暂未找到资料'}):result();}});
  await new Promise(resolve=>setImmediate(resolve));assert.match(body.innerHTML,/暂未找到资料/);
  let prevented=false;listeners.get('click')({target:{closest:()=>({})},preventDefault:()=>{prevented=true;}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(prevented,true);assert.deepEqual(calls[1],{expectedVersion:3,refresh:true});assert.match(body.innerHTML,/地点简介/);dispose();
});
