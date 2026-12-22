import {escapeHTML as esc} from './render.js?v=travel-dashboard-1';
import {shiftDate} from './future-schedule.js?v=future-time-20261117';

import {records} from './place-media.js?v=home-blue-1';
const icons={
  heart:'<path d="M12 21 3 12C-2 5 7 0 12 6c5-6 14-1 9 6Z"/>',
  food:'<path d="M4 3v7q3 4 6 0V3M7 3v18M19 21V3q-6 3-4 11h4"/>',
  hill:'<path d="m2 19 7-14 5 10 3-6 5 10z"/>',
  sun:'<circle cx="12" cy="12" r="5"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
  refresh:'<path d="M3 11a9 9 0 0 1 16-5l2 3m0-6v6h-6M21 13a9 9 0 0 1-16 5l-2-3m0 6v-6h6"/>',
  plane:'<path d="M17 21v-8l3.5 1.5v-2.6L17 9V5a2 2 0 1 0-4 0v4l-7.5 4v2l7.5-1.8V18l-2 1.5V21l4-1z"/>',
  home:'<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-6h6v6"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4m-8 7h2m4 0h2m-8 3h2"/>',
  map:'<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15"/>',
  spark:'<path d="M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="m15.8 3 1 2.8 3 .5 1.4 2.5-1.1 2.8 1.1 2.8-1.4 2.5-3 .5-1 2.8h-3l-2-2.3-2.9.3-2.1-2.1.3-2.9-2.3-2v-3l2.8-1 0.5-3 2.5-1.4 2.8 1.1z"/>',
  pin:'<path d="M20 10c0 5-8 10-8 10s-8-5-8-10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  pace:'<path d="M4 18a9 9 0 1 1 16 0H4Z"/><path d="m12 14 4-4M7 12h.01M12 8h.01"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>',
  bag:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12h18m-11 0v2h4v-2"/>',
  bot:'<rect x="4" y="7" width="16" height="12" rx="4"/><path d="M12 7V4m-3 8v1m6-1v1m-5 3h4M2 12v3m20-3v3"/>',
  cloud:'<path d="M18 18H6a3.5 3.5 0 0 1-.5-7A5 5 0 0 1 15 9a4.5 4.5 0 1 1 3 9Z"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  check:'<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4v2h6V4m-6 9 2 2 4-4"/>',
  document:'<path d="M6 3h8l4 4v14H6zm8 0v5h4M9 12h6m-6 4h6"/>',
};

export function dashboardIcon(name){
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${icons[name] || ''}</svg>`;
}

export const destinations=[
  {city:'杭州',place:'西湖与雷峰塔',file:'hangzhou-west-lake',original:'West_Lake_Panorama_at_Dusk.jpg',author:'Yinweichen',license:'4.0'},
  {city:'广州',place:'广州塔与珠江',file:'canton-tower',original:'Canton_Tower_at_night_Guangzhou_2024_dllu.jpg',author:'Daniel Lu',license:'4.0'},
  {city:'北京',place:'景山俯瞰故宫',file:'beijing-forbidden-city',original:'Forbidden_City_Panorama_1.jpg',author:'Tojan76',license:'3.0'},
  {city:'深圳',place:'深圳湾天际线',file:'shenzhen-bay',original:'20201112_The_skyline_at_Shenzhen_Bay.jpg',author:'Windmemories',license:'4.0'},
  {city:'苏州',place:'古城石桥水巷',file:'suzhou-canal',original:'Bridge_and_waterway_of_Suzhou,Suzhou,China.JPG',author:'Katorisi',license:'3.0'},
];
export const extraDestinations=[
  {city:'上海',place:'外滩万国建筑',file:'shanghai-bund'},
  {city:'重庆',place:'洪崖洞江景',file:'chongqing-hongyadong'},
  {city:'西安',place:'长安古城墙',file:'xian-dayanta'},
  {city:'南京',place:'玄武湖与城墙',file:'nanjing-xuanwuhu'},
  {city:'成都',place:'锦里与慢生活',file:'chengdu-jinli'},
  {city:'厦门',place:'鼓浪屿琴岛',file:'xiamen-gulangyu'},
  {city:'青岛',place:'五四广场海湾',file:'qingdao-zhanqiao'},
  {city:'三亚',place:'蜈支洲岛碧海',file:'sanya-bay'},
  {city:'大理',place:'苍山洱海三塔',file:'dali-erhai'},
  {city:'桂林',place:'漓江阳朔山水',file:'guilin-lijiang'},
  {city:'长沙',place:'橘子洲头江岸',file:'changsha-juzizhou'},
  {city:'武汉',place:'黄鹤楼与长江',file:'wuhan-huanghelou'},
  {city:'哈尔滨',place:'中央大街欧韵',file:'harbin-sophia'},
  {city:'拉萨',place:'布达拉宫雪域',file:'lhasa-potala'},
  {city:'新疆',place:'天山天池风光',file:'xinjiang-sailimu'},
];
export const heroSlides=[...destinations,...extraDestinations];
const media=record=>`/js/place-media/${record.file}.jpg`;
const shanghaiDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const paceNames={RELAXED:'舒缓',NORMAL:'正常',COMPACT:'紧凑'};

export function buildHomeTrip({city,startDate,endDate,pace},contextMode='VISITOR'){
  const destination=String(city || '').trim();
  if(!destination || destination.length>40)throw new Error('请输入 1 至 40 字的目的地');
  const dayNumber=value=>{
    const date=new Date(`${value}T00:00:00Z`);
    return Number.isFinite(+date) && date.toISOString().slice(0,10)===value?+date:NaN;
  };
  const days=(dayNumber(endDate)-dayNumber(startDate))/86400000+1;
  if(!Number.isFinite(days))throw new Error('请选择有效的出发和结束日期');
  if(days<1)throw new Error('出发日期晚于结束日期');
  if(days>14)throw new Error('行程日期应为连续 1 至 14 天');
  return {title:`${destination}${days}日游`,city:destination,startDate,endDate,contextMode,
    preferences:{pace:Object.hasOwn(paceNames,pace)?pace:'NORMAL'}};
}

export function matchHomeTrips(trips,draft){
  const cityKey=value=>String(value || '').normalize('NFKC').trim().replace(/市$/,'').toLowerCase();
  const key=cityKey(draft.city);
  const sameCity=trips.filter(t=>key && !t.deletedAt && t.dataMode!=='DEMO' && cityKey(t.city)===key);
  const sameDates=t=>t.startDate===draft.startDate && t.endDate===draft.endDate;
  const exact=sameCity.filter(sameDates);
  return {
    resume:exact.length===1?exact[0]:null,
    choices:[...exact,...sameCity.filter(t=>!sameDates(t)).sort((a,b)=>b.startDate.localeCompare(a.startDate))],
  };
}

function cardHeading(icon,title,action=''){
  return `<div class="home-card-head"><h2>${dashboardIcon(icon)}${title}</h2>${action}</div>`;
}

function tripTiles(trips,activeId){
  if(!trips.length)return `<div class="home-trips-empty">${dashboardIcon('bag')}<p>还没有行程</p><button type="button" class="home-card-link" data-action="create-trip">新建行程 ${dashboardIcon('arrow')}</button></div>`;
  return trips.slice(0,3).map(trip=>{
    const cover=destinations.find(item=>item.city===String(trip.city || '').trim().replace(/市$/,''));
    const current=trip.id===activeId;
    const date=trip.startDate===trip.endDate?trip.startDate:`${trip.startDate} — ${trip.endDate}`;
    return `<button type="button" class="home-trip-tile${current?' is-current':''}" data-home-open-trip="${esc(trip.id)}">
      ${cover?`<img src="${media(cover)}" alt="" loading="lazy" />`:''}
      <span class="home-trip-badge">${current?'当前行程':trip.dataMode==='DEMO'?'示例行程':esc(trip.city || '个人行程')}</span>
      <span class="home-trip-foot"><span><b>${esc(trip.title)}</b><small>${esc(date)}</small></span><span class="home-trip-arrow">${dashboardIcon('arrow')}</span></span>
    </button>`;
  }).join('');
}

export function homeDashboardHTML({city='',trips=[],activeId,pace='NORMAL',now=Date.now(),localRoutes=null}={}){
  const today=shanghaiDate.format(now), start=shiftDate(today,1), end=shiftDate(today,3);
  const tools=[['spark','AI 攻略','ai-guide'],['document','导入攻略','import'],['map','行程地图','map'],['cloud','实时天气','weather'],['food','附近美食','food'],['check','打包清单','packing'],['download','导出行程','export'],['heart','我的收藏','saved']];
  const firstSlide=heroSlides[Math.floor(Math.random()*heroSlides.length)] || destinations[0];
  return `
    <div class="sx-main">
    <section class="home-hero" aria-labelledby="homeTitle" data-hero-city-current="${esc(firstSlide.city)}">
      <img class="home-hero-bg is-active" data-hero-layer="a" src="${media(firstSlide)}" alt="" fetchpriority="high" />
      <img class="home-hero-bg is-standby" data-hero-layer="b" src="${media(firstSlide)}" alt="" aria-hidden="true" />
      <div class="home-hero-title">
        <div class="home-hero-badge" data-hero-badge>
          <button type="button" class="home-hero-city-btn" data-home-city="${esc(firstSlide.city)}" title="点击将此城市填入目的地">
            ${dashboardIcon('pin')}<b data-hero-city>${esc(firstSlide.city)}</b><span data-hero-place>${esc(firstSlide.place)}</span>
          </button>
          <button type="button" class="home-hero-next-btn" data-hero-next aria-label="换一张城市风景" title="换一张风景">${dashboardIcon('refresh')}</button>
        </div>
        <h1 id="homeTitle">开启你的专属旅行计划</h1><p>${localRoutes?'本地版 · 试试杭州三日游，或自选景点安排路线':'从一处心动的风景出发'}</p>
      </div>
      <div class="home-planner-box">
        <div class="home-plan-tabs" aria-label="规划方式">
          <button type="button" class="home-plan-tab is-active" data-home-mode="VISITOR" aria-pressed="true">${dashboardIcon('spark')}${localRoutes?'本地路线':'AI 智能规划'}</button>
          <button type="button" class="home-plan-tab" data-home-mode="IMPORT" aria-pressed="false"${localRoutes?' disabled title="需先配置 DeepSeek"':''}>攻略导入</button>
          <button type="button" class="home-plan-tab" data-home-mode="PICKS" aria-pressed="false">自选景点规划</button>
        </div>
        <form class="home-plan-form" id="homeQuickPlanForm">
          <label class="home-in home-destination-field"><span>${dashboardIcon('pin')}目的地</span><input name="city" type="text" placeholder="输入城市" required maxlength="40" value="${esc(city)}" /></label>
          <fieldset class="home-in home-date-field"><legend class="sr-only">出行日期</legend><span aria-hidden="true">${dashboardIcon('calendar')}出行日期</span><div class="home-date-inputs"><input name="startDate" type="date" required value="${start}" aria-label="出发日期" /><span aria-hidden="true">—</span><input name="endDate" type="date" required value="${end}" aria-label="结束日期" /></div></fieldset>
          <label class="home-in home-pace-field"><span>${dashboardIcon('pace')}出行节奏</span><select name="pace">${Object.entries(paceNames).map(([value,label])=>`<option value="${value}"${pace===value?' selected':''}>${label}</option>`).join('')}</select></label>
          <button type="submit" class="home-plan-submit">${dashboardIcon('arrow')}<span>开始规划</span></button>
          <div class="route-entry" data-import-box hidden>
            <textarea name="guideText" rows="3" maxlength="6000" aria-label="攻略文字" placeholder="粘贴游记或攻略文字，例如「第一天逛西湖和断桥，第二天去灵隐寺」。"></textarea>
            <small>AI 将提取地点并按原文分天，确认预览后新建行程。</small>
          </div>
          <div class="route-entry" data-pick-box hidden>
            <div class="poi-suggest-wrap">
              <div class="route-row"><input name="placeName" maxlength="80" aria-label="景点名称" placeholder="搜索或输入想去的景点、餐厅"><button type="button" data-add-place>＋ 添加</button></div>
              <div class="poi-suggest-list" role="listbox" hidden></div>
            </div>
            <input type="hidden" name="address"><input type="hidden" name="lat"><input type="hidden" name="lon">
            <div data-places class="route-row" aria-live="polite"></div>
            <small>${localRoutes?'直接输入景点名称，按顺序添加，最多选 20 站。确认预览后新建行程。':'最多选 20 站，优先从搜索结果添加。AI 排序后按天分配，确认预览后新建行程。'}</small>
          </div>
        </form>
      </div>
    </section>
    <section class="home-card home-destinations">
      ${cardHeading('pin','热门目的地',`<button class="home-card-link" data-sx="more">${dashboardIcon('refresh')}换一批</button>`)}
      <div class="home-dest-grid">${destinationButtons(0)}</div>
    </section>
    <section class="home-card home-recent">
      ${cardHeading('bag','继续我的行程','<button type="button" class="home-card-link" data-home-go="trips">管理全部 →</button>')}
      <div class="home-trips-grid">${tripTiles(trips,activeId)}</div>
    </section>
    <section class="home-card sx-routes">
      <div class="sx-tabs"><button data-sx="routes">${dashboardIcon('map')}精选路线</button><button data-sx="food">${dashboardIcon('food')}当地美食</button><button data-sx="steps">旅行足迹</button></div>
      <div class="sx-themes" role="group" aria-label="精选路线主题">${[[0,'hill','自然山水'],[1,'sun','海滨度假'],[2,'home','历史人文'],[4,'map','周边自驾']].map(([id,icon,label])=>`<button data-theme-id="${id}">${dashboardIcon(icon)}${label}</button>`).join('')}</div>
      <div class="sx-list"></div>
    </section></div>
    <div class="sx-rail">
    <section class="sx-weather" aria-label="目的地天气"></section>
    <section class="home-card home-ai-card">
      ${cardHeading('spark','AI 旅行助手')}
      <div class="home-ai-body"><span class="home-ai-orb">${dashboardIcon('bot')}</span><button type="button" class="home-ai-bubble" data-home-tool="assistant">想去哪里？我来帮你安排路线。${dashboardIcon('chevron')}</button></div>
      <div class="home-ai-chips"><button type="button" data-home-ask="外面下雨了，帮我把户外景点换成室内备选">${dashboardIcon('cloud')}雨天室内路线</button><button type="button" data-home-ask="今天想轻松一点，帮我调整路线和停留时间">${dashboardIcon('pace')}轻松一点</button></div>
      <form class="sx-ask"><input required maxlength="300" aria-label="向 AI 旅行助手提问" placeholder="输入你的旅行想法…" /><button aria-label="发送">${dashboardIcon('arrow')}</button></form>
    </section>
    <section class="home-card home-tool-card">
      ${cardHeading('bag','旅行工具')}
      <div class="home-tools-grid">${tools.map(([icon,label,action])=>`<button type="button" data-home-tool="${action}"><span class="home-tool-icon">${dashboardIcon(icon)}</span>${label}</button>`).join('')}</div>
    </section>
    <section class="home-card home-prep-card">
      ${cardHeading('check','行前准备','<button class="home-card-link" data-home-tool="packing">全部清单 →</button>')}
      <div class="sx-tasks"></div>
    </section></div>
    <details class="home-photo-credits"><summary>照片来源</summary><ul>${destinations.map(item=>`<li><a href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(item.original)}" target="_blank" rel="noopener noreferrer">${item.place} · ${item.author}</a> · <a href="https://creativecommons.org/licenses/by-sa/${item.license}/" target="_blank" rel="noopener noreferrer">CC BY-SA ${item.license}</a></li>`).join('')}${records.filter(x=>!destinations.some(d=>d.file===x.file)).map(x=>`<li><a href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(x.original)}" target="_blank" rel="noopener noreferrer">${x.label} · ${x.author}</a> · <a href="${x.licenseUrl}">${x.license}</a></li>`).join('')}</ul></details>`;
}

export function destinationButtons(batch=0){
  const totalBatches=Math.max(1,Math.ceil(heroSlides.length/5));
  const idx=((Number(batch)||0)%totalBatches+totalBatches)%totalBatches;
  const list=heroSlides.slice(idx*5,idx*5+5);
  return list.map(item=>`<button type="button" class="home-dest-btn" data-home-city="${item.city}"><img src="${media(item)}" alt="" loading="lazy"><b>${item.city}</b><small>${item.place}</small></button>`).join('');
}

export const ideas=[
  ['杭州','西湖环湖慢游','leifeng','断桥残雪 白堤 曲院风荷 苏堤',[0]],
  ['杭州','龙井茶山徒步','longjing-village','龙井村 龙井八景 中国茶叶博物馆龙井馆区',[0,4]],
  ['广州','西关骑楼漫步','yongqingfang','荔湾湖公园 永庆坊 沙面岛',[2]],
  ['北京','皇城中轴线','beijing-forbidden-city','景山公园 北海公园 什刹海',[2]],
  ['深圳','深圳湾看海','shenzhen-bay','深圳湾公园 红树林海滨生态公园 欢乐海岸',[1,4]],
  ['苏州','姑苏水巷','suzhou-canal','拙政园 苏州博物馆 平江路',[2,4]],
  ['广州','西关早茶与甜品','beijing-road-gongyuanqian','陶陶居第十甫总店 上下九步行街 南信牛奶甜品专家',[3]],
  ['北京','前门京味小吃','qianmen-street','都一处烧麦馆 前门大街 便宜坊鲜鱼口店',[3]],
  ['杭州','河坊街杭帮菜','hangzhou-west-lake','知味观湖滨总店 南宋御街 河坊街',[3]],
  ['深圳','南头古城寻味','shenzhen-bay','南头古城 中山南街 南头古城南门',[3]],
  ['苏州','平江路苏式小吃','suzhou-canal','观前街 玄妙观 平江路',[3]],
].map(([city,title,file,path,themes])=>({city,title,file,themes,places:path.split(' ')}));

export function routeDays(route,date){
  return [{date,stops:route.places.map(title=>({title,placeName:title,visitMinutes:60,
    kind:/陶陶居|甜品|烧麦|便宜坊|知味观/.test(title)?'MEAL':'ATTRACTION',notes:route.title}))}];
}

export function forecastHTML(city,start,days,today=shanghaiDate.format(Date.now())){
  const delta=(Date.parse(start)-Date.parse(today))/86400000;
  const badge=delta>0?`距出发 ${delta} 天`:delta===0?'今天出发':delta<0?'出发日已过':'请选择日期';
  const dates=[today,shiftDate(today,1),shiftDate(today,2)];
  const valid=d=>d && d.city?.replace(/市$/,"")===city.replace(/市$/,"") && Number.isFinite(d.highC) && Number.isFinite(d.lowC);
  const day=dates.map(date=>days?.find(d=>d.date===date && valid(d)));
  const now=day[0];
  return `<div><b>${dashboardIcon('pin')}${esc(city||'目的地天气')}</b><span>${badge}</span></div>
    <div class="sx-temp">${dashboardIcon(now?.description==='晴'?'sun':'cloud')}${now?`<strong>${now.highC}°</strong> 今日最高 · ${esc(now.description)}`:!city?'选择城市查看天气':!days?'正在查询天气…':'未查找到天气'}<button data-sx="retry" aria-label="刷新天气">${dashboardIcon('refresh')}</button></div>
    <div class="sx-days">${dates.map((date,i)=>`<div>${date.slice(5).replace('-','月')}日<b>${day[i]?esc(day[i].description):'—'}</b>${day[i]?`${day[i].highC}° / ${day[i].lowC}°`:'—'}</div>`).join('')}</div>`;
}

