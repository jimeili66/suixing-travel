import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {buildHomeTrip, matchHomeTrips, homeDashboardHTML} from './home-dashboard.js';
import {mountExplore} from './home-explore.js';

test('food has one entry and only featured routes expose theme filters',()=>{
  const html=homeDashboardHTML();
  assert.doesNotMatch(html,/美食之旅/);
  assert.match(html,/data-sx="food"[^>]*>.*当地美食/);
  assert.deepEqual([...html.matchAll(/data-theme-id="(\d+)"/g)].map(m=>m[1]),['0','1','2','4']);
  const themes={},list={classList:{add(){},remove(){}},closest:()=>({scrollIntoView(){}})};
  const parts={'#homeQuickPlanForm':{elements:{city:{value:''},startDate:{value:''}}},
    '.sx-themes':themes,'.sx-list':list,'.sx-ask':{},'.sx-weather':{},'.sx-tasks':{}};
  const root={querySelector:s=>parts[s],querySelectorAll:()=>[]};
  const open=mountExplore(root,{state:{}});
  const clickDrive=()=>root.onclick({target:{closest:()=>({dataset:{themeId:'4'}})}});
  clickDrive();
  assert.match(list.innerHTML,/龙井茶山徒步/);
  assert.doesNotMatch(list.innerHTML,/西湖环湖慢游/);
  clickDrive();
  assert.match(list.innerHTML,/西湖环湖慢游/);
  open('food');
  assert.equal(themes.hidden,true);
  assert.match(list.innerHTML,/西关早茶与甜品/);
  assert.doesNotMatch(list.innerHTML,/龙井茶山徒步/);
  open('routes');
  assert.equal(themes.hidden,false);
  assert.doesNotMatch(list.innerHTML,/西关早茶与甜品/);
});

test('keyless home explains local routes and manual entry',()=>{
  const local=homeDashboardHTML({localRoutes:{杭州:3}});
  assert.match(local,/本地路线/);
  assert.match(local,/直接输入景点名称/);
  assert.match(local,/data-home-mode="IMPORT"[^>]*disabled/);
  assert.match(homeDashboardHTML(),/AI 智能规划/);
});

test('quick planning sends the chosen rhythm and a validated inclusive date range',()=>{
  const draft={city:'  苏州  ',startDate:'2028-02-28',endDate:'2028-03-01',pace:'RELAXED'};
  assert.deepEqual(buildHomeTrip(draft,'LOCAL'),{title:'苏州3日游',city:'苏州',
    startDate:draft.startDate,endDate:draft.endDate,contextMode:'LOCAL',preferences:{pace:'RELAXED'}});
  assert.throws(()=>buildHomeTrip({...draft,startDate:'2028-02-30'}),/日期/);
  assert.throws(()=>buildHomeTrip({...draft,endDate:'2028-02-27'}),/晚于/);
  assert.throws(()=>buildHomeTrip({...draft,endDate:'2028-03-13'}),/14\s*天/);
  assert.throws(()=>buildHomeTrip({...draft,city:'   '}),/目的地/);
});

test('home shows actual saved trips and uses only the matching city cover',()=>{
  const html=homeDashboardHTML({activeId:'bj',trips:[
    {id:'sz',city:'深圳市',title:'深圳 & 海边',startDate:'2026-12-19',endDate:'2026-12-20'},
    {id:'bj',city:'北京',title:'北京 <故宫>',startDate:'2026-12-19',endDate:'2026-12-19'},
    {id:'elsewhere',city:'成都',title:'成都行程',startDate:'2026-12-19',endDate:'2026-12-21'},
  ]});
  const tile=id=>html.match(new RegExp(`data-home-open-trip="${id}"[\\s\\S]*?</button>`))[0];
  assert.match(tile('sz'),/shenzhen-bay\.jpg/);
  assert.match(tile('bj'),/beijing-forbidden-city\.jpg/);
  assert.match(tile('bj'),/北京 &lt;故宫&gt;/);
  assert.doesNotMatch(tile('elsewhere'),/<img/);
  assert.doesNotMatch(html,/★\s*4\./);
  for(const [,src] of html.matchAll(/src="\/js\/([^"]+\.jpg)"/g))assert.ok(existsSync(new URL(src,import.meta.url)),src);
});


test('quick planning resumes only a unique same-city date match, excluding deleted and demo trips',()=>{
  const draft={city:' 海口市 ',startDate:'2027-02-01',endDate:'2027-02-03'};
  const trip={...draft,city:'海口',id:'existing',dataMode:'LIVE'};
  const old={...trip,id:'old',startDate:'2027-01-01',endDate:'2027-01-03'};
  const other=[{...trip,city:'海南'},{...trip,dataMode:'DEMO'},{...trip,deletedAt:'2026-12-12'}];
  assert.deepEqual(matchHomeTrips(other,draft),{resume:null,choices:[]});
  assert.deepEqual(matchHomeTrips([old,...other],draft),{resume:null,choices:[old]});
  assert.equal(matchHomeTrips([old,trip,...other],draft).resume,trip);
  const duplicates=matchHomeTrips([old,trip,{...trip,id:'second'}],draft);
  assert.equal(duplicates.resume,null);
  assert.deepEqual(duplicates.choices.map(t=>t.id),['existing','second','old']);
});

import {destinationButtons,ideas,routeDays,forecastHTML} from './home-dashboard.js';
test('both destination groups and all routes use bundled photographs',()=>{
  for(const batch of [0,1]){
    const sources=[...destinationButtons(batch).matchAll(/src="\/js\/([^"]+)"/g)];
    assert.equal(sources.length,5);
    for(const [,file] of sources)assert.ok(existsSync(new URL(file,import.meta.url)));
  }
  for(const idea of ideas){
    assert.ok(existsSync(new URL('place-media/'+idea.file+'.jpg',import.meta.url)));
    const [day]=routeDays(idea,'2027-01-02');
    assert.equal(day.date,'2027-01-02');
    assert.deepEqual(day.stops.map(s=>s.title),idea.places);
  }
});
test('weather matches city and date, preserves zero degrees and avoids stale readings',()=>{
  const day={city:'杭州市',date:'2027-01-01',highC:0,lowC:-2,description:'雪'};
  const preview=(d)=>forecastHTML('杭州','2027-01-03',[d],'2027-01-01');
  assert.match(preview(day),/0°.*今日最高 · 雪/);
  assert.match(preview(day),/距出发 2 天/);
  assert.match(preview({...day,city:'广州'}),/未查找到天气/);
  assert.match(preview({...day,date:'2026-12-31'}),/未查找到天气/);
});

test('home planning offers AI, guide import and mandatory stops',()=>{
  const html=homeDashboardHTML({});
  assert.deepEqual([...html.matchAll(/data-home-mode="([^"]+)"/g)].map(m=>m[1]),['VISITOR','IMPORT','PICKS']);
  assert.match(html,/data-import-box hidden/);
  assert.match(html,/data-pick-box hidden/);
  assert.doesNotMatch(html,/自由新建|本地周末游/);
});
