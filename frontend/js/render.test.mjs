import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as render from './render.js';
const {escapeHTML,money,distance,time,heroFigures,conditionTimestamp,durationLabel,weatherView,safeWeatherSourceURL}=render;

test('a saved photo renders immediately and is marked for retries only on load failure',()=>{
  const imageId='c'.repeat(64);
  const photo={src:`/api/trips/a/stops/b/photo/${imageId}`,imageId,label:'测试景点',author:'作者',
    sourceUrl:'https://commons.wikimedia.org/wiki/File:Test.jpg',licenseUrl:'https://creativecommons.org/licenses/by/2.0/',license:'CC BY 2.0'};
  const stop={id:'b',title:'测试景点',kind:'ATTRACTION',status:'PLANNED',photo};
  const saved=render.timelineCardsHTML([stop],[],{city:'杭州'});
  assert.match(saved,/<img data-place-photo src="\/api\/trips\/a\/stops\/b\/photo\/c{64}"/);
  assert.match(saved,/data-photo-lookup="b" data-photo-existing="true" data-photo-image-id="c{64}"/);
  assert.match(render.timelineCardsHTML([{...stop,photo:undefined}],[],{city:'杭州'}),/data-photo-lookup="b"/);
});

test('an expired card hides visit progress controls while keeping itinerary editing available',()=>{
  const stop={id:'old',title:'历史节点',status:'COMPLETED',recordedStatus:'IN_PROGRESS',clockAligned:true,scheduleExpired:true};
  const html=render.timelineCardsHTML([stop],[],{});
  assert.match(html,/时间待重设/);
  for(const action of ['complete','delay','skip'])assert.match(html,new RegExp(`data-action="${action}" data-id="old" data-visit-control hidden`));
  assert.match(html,/data-action="edit-stop" data-id="old"/);
});

test('travel rows show real durations and clock times for formal and AI cards',()=>{
  const a={id:'a',title:'广场',status:'PLANNED',plannedEndAt:'2030-01-01T03:30:00Z'},b={id:'b',title:'博物馆',status:'PLANNED',plannedStartAt:'2030-01-01T04:00:00Z'};
  const leg={fromStopId:'a',toStopId:'b',mode:'TRANSIT',durationMinutes:12,distanceMeters:900,bufferMinutes:10,sourceType:'PROVIDER'};
  for(const preview of [false,true]){
    const html=render.timelineCardsHTML([a,b],[leg],{},{preview});
    assert.match(html,/预计 12 分钟/);assert.match(html,/11:30 出发/);assert.match(html,/11:42 到达/);
    assert.match(html,/缓冲 10 分钟/);assert.doesNotMatch(html,/时长待核实|交通时长待查询/);
  }
  const unknown=render.timelineCardsHTML([a,b],[{...leg,durationMinutes:null,bufferMinutes:30}],{});
  assert.match(unknown,/暂按 30 分钟预留/);assert.doesNotMatch(unknown,/11:42 到达/);
  const overlap=render.timelineCardsHTML([a,{...b,plannedStartAt:'2030-01-01T03:45:00Z'}],[leg],{});
  assert.match(overlap,/衔接不足 7 分钟/);
});

test('stop titles open photo details in every progress state, including read-only proposals',()=>{
  const stop={id:'stop<&',title:'<img src=x>',sourceType:'USER',plannedStartAt:'2026-11-15T01:00:00Z',plannedEndAt:'2026-11-15T02:00:00Z',place:{name:'地点'}};
  for(const status of ['PLANNED','IN_PROGRESS','COMPLETED','SKIPPED']){
    const html=render.timelineCardsHTML([{...stop,status}],[],{dataMode:'LIVE'});
    assert.match(html,/<h3><button type="button" class="stop-introduction-title"/);
    assert.match(html,/class="stop-introduction-title" data-action="place-details" data-id="stop&lt;&amp;" data-place-scope="itinerary"/);
    assert.match(html,/aria-label="展开&lt;img src=x&gt;详情"/);assert.doesNotMatch(html,/<img/);
    assert.doesNotMatch(html,/data-action="ticket"/);
  }
  const proposal=render.timelineCardsHTML([{...stop,status:'PLANNED'}],[],{dataMode:'LIVE'},{preview:true});
  assert.match(proposal,/class="stop-introduction-title" data-action="place-details" data-id="stop&lt;&amp;" data-place-scope="proposal"/);
  assert.doesNotMatch(proposal,/data-route-stop|data-action="route-map-stop"/);
});

test('calligraphy heading uses the configured city, keeps long addresses readable and escapes input',()=>{
  assert.equal(typeof render.heroCityHeading,'function');
  assert.match(render.heroCityHeading('杭州'),/>杭州<\/span>/);
  assert.doesNotMatch(render.heroCityHeading('杭州'),/游客|五日游/);
  assert.match(render.heroCityHeading('浙江省杭州市西湖区'),/destination-long/);
  assert.match(render.heroCityHeading('  '),/>目的地<\/span>/);
  const malicious=render.heroCityHeading('<img src=x onerror="alert(1)">');
  assert.doesNotMatch(malicious,/<img|onerror="/);
  assert.match(malicious,/&lt;img/);
});

test('time preview preserves projected progress while hiding real itinerary actions',()=>{
  const stops=[{id:'s',title:'模拟地点',status:'IN_PROGRESS',sourceType:'USER',plannedStartAt:'2026-11-13T02:00:00Z',plannedEndAt:'2026-11-13T03:00:00Z'}];
  const html=render.timelineCardsHTML(stops,[],{dataMode:'LIVE'},{timePreview:true});
  assert.match(html,/进行中/);assert.doesNotMatch(html,/data-action="(?:complete|start|skip|delay|edit-stop|place-introduction)"/);
  assert.equal(stops[0].status,'IN_PROGRESS');
});

test('user text cannot close a text area or inject markup', () => {
  assert.equal(escapeHTML('</textarea><img src=x onerror="alert(1)"> & \'x\''), '&lt;/textarea&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;x&#39;');
});
test('unknown route and cost values stay unknown while zero remains meaningful', () => {
  assert.equal(distance(null),'待核实');
  assert.equal(money(undefined),'待核实');
  assert.equal(money(0),'¥0');
  assert.equal(distance(0),'0.0 km');
});
test('UTC transport times display in Shanghai independently of machine timezone', () => {
  assert.equal(time('2026-11-13T06:15:00Z'),'14:15');
  assert.equal(time(null),'—');
});
test('hero figures show only walking, place count and available time', () => {
  const figures=heroFigures({walkMeters:8400,stopCount:5,slackMinutes:30,forecastCostCents:36000,paidCents:34000,lockedPaidCents:18000,walkLimitMeters:12000},true);
  assert.deepEqual(figures.values,['8.4 km','5 站','30 min']);
  assert.doesNotMatch(JSON.stringify(figures),/¥|支付|费用|预算|MOCK/);
});

test('planning cards omit seeded mock/payment notes and monetary facts but retain user notes and time controls',()=>{
  const stop={id:'s1',title:'雷峰夕照',status:'PLANNED',sourceType:'MOCK',durationMinutes:90,estimatedCostCents:4000,paidCents:4000,
    plannedStartAt:'2026-11-15T08:00:00Z',plannedEndAt:'2026-11-15T09:30:00Z',notes:'MOCK 演示记录；付款、票务及营业时间均未经真实核验。',place:{address:'杭州演示地点（MOCK）'}};
  const html=render.timelineCardsHTML([stop],[],{dataMode:'DEMO'});
  assert.doesNotMatch(html,/付款|支付|票据|票务|¥|MOCK|暂无备注/);
  assert.match(html,/计划停留 90 min/);assert.match(html,/data-action="start"/);assert.match(html,/stop-introduction-title/);
  const personal=render.timelineCardsHTML([{...stop,notes:'想在塔上看夕阳'}],[],{dataMode:'LIVE'});
  assert.match(personal,/想在塔上看夕阳/);
});

test('planning warnings keep route and time constraints while removing finance and demo banners',()=>{
  const warnings=[{code:'MOCK_DATA',message:'MOCK'}, {code:'UNKNOWN_COST',message:'费用未知'}, {code:'BUDGET_EXCEEDED',message:'超预算'},
    {code:'PREPAID_STOP_REMOVED',message:'已付款'}, {code:'UNKNOWN_ROUTE',message:'路线未知'}, {code:'TERMINAL_ROUTE_UNKNOWN',message:'时间和费用须确认'}];
  assert.equal(typeof render.planningWarnings,'function');
  const kept=render.planningWarnings(warnings);
  assert.deepEqual(kept.map(w=>w.code),['UNKNOWN_ROUTE','TERMINAL_ROUTE_UNKNOWN']);
  assert.doesNotMatch(kept.map(render.planningWarningMessage).join(' '),/预算|费用|已付款|MOCK/);
});
test('condition timestamps identify demo, user and provider provenance', () => {
  assert.equal(conditionTimestamp({sourceType:'MOCK',reportedAt:'demo-time'}),'演示时间：demo-time');
  assert.equal(conditionTimestamp({sourceType:'USER',reportedAt:'user-time'}),'用户报告：user-time');
  assert.equal(conditionTimestamp({sourceType:'PROVIDER',provider:'AMAP',reportedAt:'provider-time'}),'资料发布时间：provider-time');
  assert.equal(conditionTimestamp({sourceType:'AMAP',reportedAt:'provider-time'}),'资料发布时间：provider-time');
  assert.equal(conditionTimestamp({sourceType:'PROVIDER',fetchedAt:'fetch-time'}),'资料获取时间：fetch-time');
});
test('delayed current stops distinguish the original plan from forecast total duration', () => {
  const stop={durationMinutes:105,plannedStartAt:'2026-11-13T05:45:00Z',plannedEndAt:'2026-11-13T07:30:00Z',actualStartAt:'2026-11-13T05:45:00Z',forecastEndAt:'2026-11-13T08:00:00Z'};
  assert.equal(durationLabel(stop),'计划停留 105 min · 预计总停留 135 min');
  assert.equal(durationLabel({...stop,forecastEndAt:stop.plannedEndAt}),'计划停留 105 min');
  assert.equal(durationLabel({durationMinutes:null}),'计划停留待核实');
});
test('web forecast shows a range and real weather date rather than a fabricated current temperature',()=>{
  const view=weatherView({weather:{conditionType:'FORECAST',temperatureC:99,lowC:14,highC:21,description:'多云',city:'杭州',date:'2026-11-14',sourceType:'WEB_SEARCH',provider:'DEEPSEEK',status:'AVAILABLE',appliesToItineraryDate:false},crowd:{}},{date:'2026-11-13',dataMode:'DEMO'});
  assert.match(view.weatherHTML,/温度预报/);assert.match(view.weatherHTML,/14–21/);assert.doesNotMatch(view.weatherHTML,/99/);assert.doesNotMatch(view.weatherHTML,/室外此刻/);
  assert.match(view.detailsHTML,/杭州/);assert.match(view.detailsHTML,/2026-11-14/);assert.match(view.detailsHTML,/所选行程日期不同/);assert.match(view.detailsHTML,/DEMO/);
  assert.match(view.weatherHTML,/降水概率/);assert.match(view.weatherHTML,/暂无景区客流数据/);
});
test('web observation keeps separate issue and query timestamps and safely escaped HTTPS citations',()=>{
  const view=weatherView({weather:{conditionType:'OBSERVATION',temperatureC:18.5,city:'杭州<script>',date:'2026-11-14',sourceType:'WEB_SEARCH',status:'AVAILABLE',reportedAt:'2026-11-14T02:00:00Z',fetchedAt:'2026-11-14T02:05:00Z',sources:[{title:'气象<来源>',url:'https://weather.example.com/report?a=1&b=2'},{title:'坏链接',url:'javascript:alert(1)'}]}},{date:'2026-11-14'});
  assert.match(view.weatherHTML,/观测温度/);assert.match(view.weatherHTML,/18.5/);assert.match(view.detailsHTML,/资料发布时间/);assert.match(view.detailsHTML,/查询时间/);
  assert.match(view.detailsHTML,/&lt;来源&gt;/);assert.match(view.detailsHTML,/noopener/);assert.match(view.detailsHTML,/href="https:\/\/weather.example.com\/report\?a=1&amp;b=2"/);assert.doesNotMatch(view.detailsHTML,/javascript:/);assert.doesNotMatch(view.detailsHTML,/<script>/);
  assert.equal(safeWeatherSourceURL('http://example.com'),null);assert.equal(safeWeatherSourceURL('https://user:secret@example.com'),null);assert.equal(safeWeatherSourceURL('https://127.0.0.1/private'),null);
});
test('search-source publication metadata is labelled as source time, never observation update time',()=>{
  const view=weatherView({weather:{sourceType:'WEB_SEARCH',status:'AVAILABLE',conditionType:'FORECAST',lowC:15,highC:19,reportedAt:'2026-11-14T00:00:00Z',reportedAtKind:'SEARCH_SOURCE_TIME',notice:'来源标注时间不等于气象观测时间',fetchedAt:'2026-11-14T02:00:00Z'}},{});
  assert.match(view.detailsHTML,/来源标注时间（北京时间）/);assert.match(view.detailsHTML,/来源标注时间不等于气象观测时间/);assert.doesNotMatch(view.detailsHTML,/资料发布时间/);assert.doesNotMatch(view.detailsHTML,/观测更新/);
  assert.equal(weatherView({weather:{status:'UNAVAILABLE',queryState:'NOT_QUERIED'}},{}).stamp,'尚未查询');
});
test('weather date mismatch keeps the dedicated notice and suppresses its duplicate warning code',()=>{
  const view=weatherView({weather:{date:'2026-11-14',temperatureC:18,appliesToItineraryDate:false},warnings:[{code:'WEATHER_DIFFERENT_DATE',message:'重复日期提醒'},{code:'OTHER_WARNING',message:'其他资料提醒'}]},{date:'2026-11-13'});
  assert.match(view.detailsHTML,/天气对应实际今天，所选行程日期不同/);assert.doesNotMatch(view.detailsHTML,/重复日期提醒/);assert.match(view.detailsHTML,/其他资料提醒/);
  assert.match(weatherView({weather:{date:'2026-11-13',temperatureC:18},warnings:[{code:'WEATHER_DIFFERENT_DATE',message:'服务端日期提醒'}]},{date:'2026-11-13'}).detailsHTML,/服务端日期提醒/);
});
test('missing weather displays the exact unavailable sentence without numeric placeholders',()=>{
  const view=weatherView({weather:{status:'UNAVAILABLE',temperatureC:28,queryState:'NOT_QUERIED'}},{});
  assert.match(view.weatherHTML,/未查找到天气/);assert.doesNotMatch(view.weatherHTML,/28|°C|—/);
});

test('only official and time-preview cards can link to the current itinerary map',()=>{
  const stop={id:'stop"&',title:'雷峰夕照',status:'PLANNED'};
  for(const timePreview of [false,true]){
    const html=render.timelineCardsHTML([stop],[],{},{timePreview});
    assert.match(html,/data-route-stop="stop&quot;&amp;"/);
    assert.match(html,/data-action="route-map-stop" data-id="stop&quot;&amp;"/);
  }
  const proposal=render.timelineCardsHTML([stop],[],{},{preview:true});
  assert.doesNotMatch(proposal,/data-route-stop|route-map-stop/);
  assert.match(render.nextStopHTML(stop),/data-action="route-timeline-stop" data-id="stop&quot;&amp;"/);
  assert.doesNotMatch(render.nextStopHTML(null),/<button/);
});

test('destination cards distinguish details from navigation and persisted actions',()=>{
  const stop={id:'stop"&',title:'南越王博物院（王墓展区）',status:'PLANNED'};
  const official=render.timelineCardsHTML([stop],[],{city:'广州'});
  assert.match(official,/\/js\/place-media\/nanyue-tomb\.jpg/);
  assert.match(official,/data-action="place-details" data-id="stop&quot;&amp;"/);
  assert.match(official,/route-map-stop/);
  const proposal=render.timelineCardsHTML([stop],[],{city:'广州'},{preview:true});
  assert.match(proposal,/data-place-scope="proposal"/);
  assert.doesNotMatch(proposal,/route-map-stop|data-action="edit-stop"/);
  const simulation=render.timelineCardsHTML([stop],[],{city:'广州'},{timePreview:true});
  assert.match(simulation,/data-place-scope="simulation"/);
  assert.doesNotMatch(simulation,/data-action="place-introduction"/);
  const unknown=render.timelineCardsHTML([{...stop,title:'南越王博物院（王宫展区）'}],[],{city:'广州'});
  assert.doesNotMatch(unknown,/nanyue-tomb\.jpg/);
  assert.match(unknown,/暂无实景照片/);
});

test('missing meals keep an attributed illustration in preview, saved cards and details',()=>{
  const stop={id:'tea',title:'恒兴发茶店（博爱南路店）',kind:'MEAL',status:'PLANNED'};
  const official=render.timelineCardsHTML([stop],[],{city:'海南'});
  const proposal=render.timelineCardsHTML([stop],[],{city:'海南'},{preview:true});
  for(const html of [official,proposal,render.placePhotoHTML(null,{kind:'MEAL',detail:true})]){
    assert.match(html,/data-scene="tea"/);
    assert.match(html,/餐饮示意图/);
    assert.doesNotMatch(html,/data-place-photo|data-photo-existing/);
  }
  assert.match(official,/data-photo-lookup="tea"/);
  assert.doesNotMatch(proposal,/data-photo-lookup/);
  const working=render.placePhotoHTML({src:'/pic.jpg',label:'test'},{kind:'MEAL'});
  assert.match(working,/data-scene="tea" hidden/);
});

test('condition tiles preserve measured zero values and distinguish missing crowd',()=>{
  const weather={conditionType:'FORECAST',lowC:0,highC:5,description:'小雨',rainProbability:0,rainSource:'Open-Meteo'};
  const view=weatherView({weather});
  assert.match(view.weatherHTML,/0<small>%/);
  assert.match(view.weatherHTML,/天气状况/);
  assert.match(view.weatherHTML,/Open-Meteo/);
  const known=weatherView({weather,crowd:{value:0}});
  assert.match(known.weatherHTML,/客流/);
  assert.doesNotMatch(known.weatherHTML,/暂无景区客流数据/);
});
