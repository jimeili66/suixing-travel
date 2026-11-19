import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Dynamic import lets the first TDD run describe the missing feature as an assertion.
let module;
try { module=await import('./hero-image.js'); } catch {}
const context={accountId:'alice',tripId:'trip-a',city:'杭州',version:3,loadEpoch:1};
const photo={status:'AVAILABLE',city:'杭州',imageUrl:`/api/trips/trip-a/hero-image/file/${'a'.repeat(64)}`,sourceUrl:'https://www.pexels.com/photo/west-lake-12345/',sourceName:'Pexels',licenseUrl:'https://www.pexels.com/license/',subject:'西湖'};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function setup(options={}){
  assert.equal(typeof module?.createHeroImage,'function','hero image controller is available');
  let current={...context};const states=[],calls=[],storage=new Map();
  const controller=module.createHeroImage({getContext:()=>current,request:async(path,opts)=>{calls.push({path,...opts});return photo;},loadImage:async()=>({tagName:'IMG'}),storage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},onChange:update=>states.push(update),...options});
  return {controller,states,calls,storage,setContext:value=>{current=value;}};
}
test('cached photo uses metadata GET only and publishes only after image decoding',async()=>{
  const decoded=deferred();const {controller,states,calls}=setup({loadImage:()=>decoded.promise});
  const pending=controller.load();await Promise.resolve();assert.equal(states.some(s=>s.image),false);
  decoded.resolve({tagName:'IMG'});await pending;
  assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');assert.equal(states.at(-1).status,'AVAILABLE');
  await controller.load();assert.equal(calls.length,1);
});

test('destination and date are sent and an old city or different place photo is rejected',async()=>{
  const target={...context,date:'2026-11-13',destination:'雷峰塔',stopId:'tower'};
  const targetPhoto={...photo,date:target.date,destination:target.destination,stopId:target.stopId,imageUrl:photo.imageUrl+'?date=2026-11-13'};
  assert.ok(module.validateHeroImage(targetPhoto,target));
  for(const changed of [{destination:'西湖'},{stopId:'museum'},{date:'2026-11-14'}])assert.equal(module.validateHeroImage({...targetPhoto,...changed},target),null);
  const calls=[];const {controller,states}=setup({getContext:()=>target,request:async(path,opts)=>{calls.push({path,...opts});return opts.method==='GET'?{status:'NOT_SEARCHED',city:'杭州',date:target.date,destination:target.destination,stopId:target.stopId}:targetPhoto;}});
  await controller.load();
  assert.equal(calls[0].path,'/trips/trip-a/hero-image?date=2026-11-13');
  assert.equal(calls[1].body.date,'2026-11-13');
  assert.equal(states.at(-1).message,'城市地标 · 西湖');
});

test('changing only the destination, stop or selected date discards a pending photo',async()=>{
  for(const changed of [{destination:'雷峰塔'},{stopId:'tower'},{date:'2026-11-14'}]){
    const reply=deferred();const {controller,states,setContext}=setup({request:()=>reply.promise});
    const pending=controller.load();setContext({...context,...changed});reply.resolve(photo);await pending;
    assert.equal(states.some(s=>s.status==='AVAILABLE'),false);
  }
});

test('city landmark stays the background regardless of the next stop or activity status',()=>{
  const current={id:'museum',title:'展馆',status:'IN_PROGRESS'};
  const next={id:'tower',title:'雷峰夕照',place:{name:'雷峰塔'},status:'PLANNED'};
  const day={date:'2026-11-13'},trip={city:'广州'};
  for(const data of [{current,next,stops:[current,next]},{current,stops:[current]},{stops:[{...current,status:'COMPLETED'}]},{stops:[{...current,status:'SKIPPED'}]},{stops:[]}]){
    assert.deepEqual(module.heroDestination({trip,day,...data}),{date:day.date,destination:'广州',stopId:null});
  }
});

test('new city loads a landmark photo and keeps it after adding attractions',async()=>{
  const day={date:'2026-11-15'};
  const target={...context,city:'苏州',...module.heroDestination({trip:{city:'苏州'},day,stops:[]})};
  assert.deepEqual({destination:target.destination,stopId:target.stopId},{destination:'苏州',stopId:null});
  const cityPhoto={...photo,subject:'苏州地标建筑',city:'苏州',date:day.date,destination:'苏州',stopId:null,imageUrl:photo.imageUrl+'?date='+day.date};
  const calls=[];
  const {controller,states}=setup({getContext:()=>target,request:async(path,opts)=>{
    calls.push({path,...opts});return opts.method==='GET'?{status:'NOT_SEARCHED',city:'苏州'}:cityPhoto;
  }});
  await controller.load();
  assert.equal(calls.length,2);
  assert.equal(states.at(-1).status,'AVAILABLE');
  assert.equal(states.at(-1).message,'城市地标 · 苏州地标建筑');
  const attraction={...target,...module.heroDestination({trip:{city:'苏州'},day,next:{id:'garden',title:'拙政园'}})};
  assert.equal(attraction.destination,'苏州');
  assert.ok(module.validateHeroImage(cityPhoto,attraction));
  assert.equal(module.heroDestination({trip:{city:'苏州'},day,stops:[{id:'skip',title:'旧地点',status:'SKIPPED'}]}).destination,'苏州');
});
test('NOT_SEARCHED searches once with expectedVersion and refresh is explicit',async()=>{
  const calls=[];const {controller}=setup({request:async(path,opts)=>{calls.push({path,...opts});return opts.method==='GET'?{status:'NOT_SEARCHED',city:'杭州'}:photo;}});
  const first=controller.load();await controller.load();await first;await controller.load();
  assert.equal(calls.length,2);assert.equal(calls[1].path,'/trips/trip-a/hero-image/search');assert.deepEqual(calls[1].body,{expectedVersion:3,refresh:false});
  await controller.refresh();assert.equal(calls.length,3);assert.deepEqual(calls[2].body,{expectedVersion:3,refresh:true});
});
test('each account, trip, city, version and load epoch change suppresses old metadata',async()=>{
  for(const changed of [{accountId:'bob'},{tripId:'trip-b'},{city:'上海'},{version:4},{loadEpoch:2}]){
    const reply=deferred();let loads=0;const {controller,states,setContext}=setup({request:()=>reply.promise,loadImage:async()=>{loads++;return {};}});
    const pending=controller.load();setContext({...context,...changed});reply.resolve(photo);await pending;
    assert.equal(loads,0);assert.equal(states.some(s=>s.status==='AVAILABLE'),false);
  }
});
test('invalidation aborts and clears immediately; late image onload cannot restore previous city',async()=>{
  const decoded=deferred();let signal;const {controller,states}=setup({loadImage:(_,options)=>{signal=options.signal;return decoded.promise;}});
  const pending=controller.load();await Promise.resolve();controller.invalidate();assert.equal(signal.aborted,true);assert.equal(states.at(-1).status,'IDLE');
  decoded.resolve({tagName:'IMG'});await pending;assert.equal(states.at(-1).status,'IDLE');
});
test('every identity field also blocks a photo that finishes decoding after context changed',async()=>{
  for(const changed of [{accountId:'bob'},{tripId:'trip-b'},{city:'上海'},{version:4},{loadEpoch:2}]){
    const decoded=deferred();const {controller,states,setContext}=setup({loadImage:()=>decoded.promise});
    const pending=controller.load();await Promise.resolve();setContext({...context,...changed});decoded.resolve({tagName:'IMG'});await pending;
    assert.equal(states.some(s=>s.status==='AVAILABLE'),false);
  }
});
test('unavailable results, provider failure and image decode failure leave the original pattern',async()=>{
  for(const options of [{request:async()=>({status:'NOT_FOUND',city:'杭州'})},{request:async()=>{throw new Error('provider secret');}},{loadImage:async()=>{throw new Error('decode failed');}}]){
    const {controller,states}=setup(options);await controller.load();assert.equal(states.at(-1).image,undefined);assert.equal(states.at(-1).pending,false);assert.notEqual(states.at(-1).status,'AVAILABLE');assert.doesNotMatch(states.at(-1).message,/secret|decode failed/);
  }
});
test('only exact trip-bound local image paths and allowed Pexels links are accepted',()=>{
  assert.equal(typeof module?.validateHeroImage,'function','hero image validator is available');
  assert.ok(module.validateHeroImage(photo,context));
  const variants=[{city:'上海'},{imageUrl:photo.imageUrl+'?url=https://evil.test'},{imageUrl:photo.imageUrl+'#x'},{imageUrl:'https://evil.test/image.jpg'},{imageUrl:'https://app.test'+photo.imageUrl},{imageUrl:photo.imageUrl.replace('trip-a','trip-b')},{imageUrl:photo.imageUrl.replace('a'.repeat(64),'../x')},{sourceName:'Other'},{sourceUrl:'https://pexels.com.evil.test/photo/lake-123/'},{sourceUrl:'http://www.pexels.com/photo/lake-123/'},{sourceUrl:'https://user@www.pexels.com/photo/lake-123/'},{sourceUrl:'https://www.pexels.com/photo/lake-123/?redirect=evil'},{sourceUrl:'javascript:alert(1)'},{licenseUrl:'https://evil.test/license/'}];
  for(const changed of variants)assert.equal(module.validateHeroImage({...photo,...changed},context),null,JSON.stringify(changed));
});
test('restore persists for this account, trip and city and manual update re-enables the photo',async()=>{
  const {controller,states,calls,setContext}=setup();await controller.load();controller.restore();assert.equal(states.at(-1).status,'ORIGINAL');
  setContext({...context,version:4,loadEpoch:2});await controller.load();assert.equal(calls.length,1);assert.equal(states.at(-1).status,'ORIGINAL');
  await controller.refresh();assert.equal(calls.length,2);assert.equal(states.at(-1).status,'AVAILABLE');
  controller.restore();setContext({...context,accountId:'bob',loadEpoch:3});await controller.load();assert.equal(calls.length,3);
});
test('original preference works with unavailable browser storage and restore cancels in-flight search',async()=>{
  const reply=deferred();const {controller,states}=setup({request:()=>reply.promise,storage:{getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}}});
  const pending=controller.load();controller.restore();reply.resolve(photo);await pending;assert.equal(states.at(-1).status,'ORIGINAL');await controller.load();assert.equal(states.at(-1).status,'ORIGINAL');
});
test('dashboard wires hero loading independently after render and clears before awaiting trip switches or logout',async()=>{
  const source=await readFile(new URL('./actions.js',import.meta.url),'utf8');
  assert.match(source,/import \{createHeroImage,renderHeroImage,heroDestination\} from '\.\/hero-image\.js(?:\?[^']+)?'/);
  const tripLoad=source.slice(source.indexOf('async function loadTrip('),source.indexOf('async function refresh()'));
  assert.ok(tripLoad.includes('invalidateHeroImage()'));
  assert.ok(tripLoad.indexOf('invalidateHeroImage()')<tripLoad.indexOf('await api('));
  assert.ok(tripLoad.indexOf('heroImage.load()')>tripLoad.indexOf('renderDashboard('));
  const logout=source.slice(source.indexOf("id=\"logoutBtn\""),source.indexOf('async function tripsDialog()'));
  assert.ok(logout.includes('invalidateHeroImage()'));
  assert.ok(logout.indexOf('invalidateHeroImage()')<logout.indexOf("await api('/auth/logout'"));
});

class TestImage{
  static last;
  constructor(){TestImage.last=this;this.attributes={};this.naturalWidth=1600;this.naturalHeight=900;}
  setAttribute(key,value){this.attributes[key]=value;}
  removeAttribute(key){delete this.attributes[key];if(key==='src')this.src='';}
}
test('real image loader waits for decoding and sets decorative image privacy attributes',async()=>{
  const decoded=deferred();let completed=false;
  const pending=module.loadHeroImage(photo.imageUrl,{ImageClass:TestImage}).then(image=>{completed=true;return image;});
  const image=TestImage.last;image.decode=()=>decoded.promise;
  assert.equal(image.src,photo.imageUrl);assert.equal(image.referrerPolicy,'no-referrer');assert.equal(image.alt,'');assert.equal(image.attributes['aria-hidden'],'true');
  image.onload();await Promise.resolve();assert.equal(completed,false);
  decoded.resolve();assert.equal(await pending,image);assert.equal(image.onload,null);assert.equal(image.onerror,null);
});
test('real image loader clears failed or aborted requests, including abort during decoding',async()=>{
  for(const mode of ['error','decode','empty','abort','abort-decoding']){
    const abort=new AbortController(),decoded=deferred();
    const pending=module.loadHeroImage(photo.imageUrl,{ImageClass:TestImage,signal:abort.signal});
    const rejected=assert.rejects(pending);const image=TestImage.last;
    if(mode==='error')image.onerror();
    if(mode==='decode'){image.decode=async()=>{throw Error('decode');};image.onload();}
    if(mode==='empty'){image.naturalWidth=0;image.onload();}
    if(mode==='abort')abort.abort();
    if(mode==='abort-decoding'){image.decode=()=>decoded.promise;image.onload();abort.abort();decoded.resolve();}
    await rejected;assert.equal(image.src,'');assert.equal(image.onload,null);assert.equal(image.onerror,null);
  }
});
