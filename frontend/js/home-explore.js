import {addPackingItem} from './packing-items.js';
import {ideas,routeDays,dashboardIcon as icon,forecastHTML,destinationButtons,buildHomeTrip,heroSlides} from './home-dashboard.js?v=route-themes-2';
import {escapeHTML as esc} from './render.js?v=travel-dashboard-1';
import {api,applyImportedGuide} from './api.js?v=6';

const forecastCache=new Map();
const cityKey=v=>v.trim().replace(/市$/,'');
export function mountExplore(root,{state,dialog,closeDialog,pending,authDialog,notify,loadTrips,loadPackingStore,savePackingStore,openHomeTool,send,fillHomeCity,nearbyFoodDialog}){
  const form=root.querySelector('#homeQuickPlanForm'),list=root.querySelector('.sx-list');
  const account=state.user?.id,trip=state.trip;
  const key='suixing:routes:'+account;
  let favorites=new Set(),mode='routes',theme=null,batch=0;
  try{favorites=new Set(JSON.parse(localStorage.getItem(key)||'[]'));}catch{}
  const city=()=>form.elements.city.value.trim();
  const weather=root.querySelector('.sx-weather');
  let timer,epoch=0;
  function weatherFxKind(days){
    const text=String(days?.[0]?.dayweather || days?.[0]?.description || days?.[0]?.weather || '').trim();
    if(/雪|冰雹/.test(text))return 'snow';
    if(/雨|雷/.test(text))return 'rain';
    if(/晴/.test(text))return 'sun';
    if(text)return 'cloud';
    return 'sun';
  }
  async function forecast(force=false){
    const id=++epoch,name=city(),start=form.elements.startDate.value;
    const draw=days=>{
      if(id===epoch && weather.isConnected){
        weather.innerHTML=forecastHTML(name,start,days);
        weather.dataset.weatherFx=weatherFxKind(days);
      }
    };
    if(!name||!account)return draw([]);
    const cached=forecastCache.get(name);
    if(!force && cached?.until>Date.now())return draw(cached.days);
    draw(null);
    try{
      const days=await api('/home/forecast?city='+encodeURIComponent(name));
      if(days.length)forecastCache.set(name,{days,until:Date.now()+900000});
      draw(days);
    }catch{draw([]);}
  }
  function show(modeName,filter=null,scroll=true){
    mode=modeName;theme=filter;
    root.querySelector('.sx-themes').hidden=mode!=='routes';
    root.querySelectorAll('.sx-tabs button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.sx===mode));
    root.querySelectorAll('[data-theme-id]').forEach(b=>b.setAttribute('aria-pressed',String(theme)===b.dataset.themeId));
    const sorted=ideas.filter(r=>mode==='saved'?favorites.has(r.title):theme!==null?r.themes.includes(theme):r.themes.includes(3)===(mode==='food'))
      .sort((a,b)=>Number(b.city===cityKey(city()))-Number(a.city===cityKey(city())));
    list.innerHTML=(mode==='saved'?'<b class="sx-summary">我的收藏 · 此浏览器</b>':'')+
      (sorted.length?sorted.map(r=>`<article><img alt="" src="/js/place-media/${r.file}.jpg"><div><b>${r.title}</b><small>${r.city} · ${r.places.join(' → ')}</small></div>
      <div class="sx-actions"><button data-like="${ideas.indexOf(r)}" aria-label="收藏${r.title}" aria-pressed="${favorites.has(r.title)}">${icon('heart')}</button><button data-use="${ideas.indexOf(r)}">一键使用</button></div></article>`).join(''):'<p>点击精选路线旁的爱心，就能在这里找到它。</p>');
    if(mode==='routes' && filter===null)list.classList.add('sx-scroll');else list.classList.remove('sx-scroll');
    list.scrollLeft=0;
    if(scroll)list.closest('section').scrollIntoView({block:'nearest'});
  }
  function use(r){
    if(!account)return authDialog();
    const date=form.elements.startDate.value;
    dialog(r.title,`<p>${r.city} · ${r.places.join(' → ')}</p><p>09:30 出发，每站 60 分钟，站间暂留 25 分钟。导入后可查询交通并调整。</p>
      <label>出行日期<input type="date" required value="${esc(date)}"></label>
      <p>只导入已有行程的空白日，或另建一日游。不会覆盖原安排。</p>
      <select aria-label="导入目标"></select><div class="dialog-actions"><button class="primary-btn" data-confirm>确认使用</button></div>`,el=>{
      const input=el.querySelector('input'),select=el.querySelector('select');
      function options(){
        const matches=state.trips.filter(t=>t.role!=='VIEWER'&&t.dataMode!=='DEMO'&&cityKey(t.city)===r.city&&t.startDate<=input.value&&t.endDate>=input.value);
        select.innerHTML=matches.map(t=>`<option value="${esc(t.id)}">${esc(t.title)} · ${esc(t.startDate)}</option>`).join('')+'<option value="">新建独立一日游</option>';
      }
      input.addEventListener('change',options);options();
      el.querySelector('[data-confirm]').onclick=()=>pending(el,async()=>{
        const date=input.value,body=buildHomeTrip({city:r.city,startDate:date,endDate:date});
        const t=select.value?await api('/trips/'+encodeURIComponent(select.value)):await api('/trips',{method:'POST',body:{...body,title:r.title}});
        if(!select.value){state.trips.push(t);options();select.value=t.id;}
        const day=t.days.find(d=>d.date===date);
        if(!day||day.stops.length||cityKey(t.city)!==r.city)throw Error('这个日期已有安排或行程已变更，请换一天或另建行程。');
        await applyImportedGuide(t.id,{expectedVersion:t.version,mode:'append',days:routeDays(r,date)});
        closeDialog();await loadTrips(t.id,date);openHomeTool('today');notify('路线已导入，可在今日行程中调整。');
      });
    });
  }
  const tasks=root.querySelector('.sx-tasks');
  function prep(){
    if(!trip){tasks.textContent='选择行程后即可添加清单事项。';return;}
    tasks.innerHTML=`<div class="sx-count" aria-live="polite"></div>
      <progress aria-label="行前准备进度"></progress>
      <div class="sx-task-list"></div>
      <form class="sx-task-add">
        <input name="item" aria-label="新增行前准备事项" placeholder="添加事项，如带雨伞" required maxlength="100" autocomplete="off">
        <button type="submit">＋ 添加</button>
      </form><div class="sx-task-msg" role="status"></div>`;
    const list=tasks.querySelector('.sx-task-list'),add=tasks.querySelector('form');
    const msg=tasks.querySelector('.sx-task-msg'),input=add.elements.item;
    const progress=tasks.querySelector('progress');
    function paint(data,added){
      const items=data.categories.flatMap(c=>c.items);
      const done=items.filter(i=>i.done).length;
      tasks.querySelector('.sx-count').textContent=trip.city+' · 已完成 '+done+' / '+items.length;
      progress.max=items.length||1;
      progress.value=done;
      list.innerHTML=items.map((x,i)=>`<label><input type="checkbox" data-task="${i}" ${x.done?'checked':''}><span>${esc(x.label)}</span></label>`).join('');
      if(added)list.children[items.indexOf(added)]?.scrollIntoView({block:'nearest'});
    }
    list.onchange=event=>{
      const data=loadPackingStore(trip.id),i=Number(event.target.dataset.task);
      const item=data.categories.flatMap(c=>c.items)[i];
      if(!item || item.label!==event.target.nextElementSibling.textContent)return paint(data);
      item.done=event.target.checked;
      const top=list.scrollTop;
      paint(savePackingStore(trip.id,data)?data:loadPackingStore(trip.id));
      list.scrollTop=top;
      list.querySelectorAll('input')[i]?.focus({preventScroll:true});
    };
    input.oninput=()=>{msg.textContent='';};
    add.onsubmit=event=>{
      event.preventDefault();
      const data=loadPackingStore(trip.id);
      const {error,item}=addPackingItem(data,input.value);
      if(error){msg.textContent=error;input.focus();return;}
      if(!savePackingStore(trip.id,data))return;
      paint(data,item);
      input.value='';msg.textContent='';input.focus({preventScroll:true});
    };
    paint(loadPackingStore(trip.id));
  }
  function explore(action){
    if(action==='more'){batch=(batch+1)%4;root.querySelector('.home-dest-grid').innerHTML=destinationButtons(batch);}
    if(action==='retry')forecast(true);
    if(action==='pack')openHomeTool('packing');
    if(action==='ideas'||action==='routes'||action==='food'||action==='saved')show(action==='ideas'?'routes':action);
    if(action==='steps'){
      if(!account)return authDialog();
      const rows=state.trips.map(t=>t.id===trip?.id?trip:t).filter(t=>t.dataMode!=='DEMO').map(t=>({...t,count:t.days?t.days.flatMap(d=>d.stops).filter(s=>s.status==='COMPLETED').length:t.completedStops})).filter(t=>t.count);
      dialog('旅行足迹',`<p>已到访 ${new Set(rows.map(t=>cityKey(t.city))).size} 座城市 · 完成 ${rows.reduce((sum,t)=>sum+t.count,0)} 站</p>`+rows.map(t=>`<p>${esc(t.title)} · ${esc(t.startDate)} · ${t.count} 站</p>`).join('')+'<p>仅统计个人行程中已标记完成的地点。</p>');
    }
    if(action==='nearby'){
      const stops=trip?.days.find(d=>d.date===state.date)?.stops||[];
      if(!stops.length){show('food');notify('当天暂无地点，先看看美食路线。');return;}
      dialog('选择附近美食的搜索起点',stops.map((s,i)=>`<button class="trip-choice" data-stop-index="${i}">${esc(s.title)}</button>`).join(''),el=>{
        el.querySelectorAll('[data-stop-index]').forEach(btn=>btn.onclick=()=>nearbyFoodDialog(stops[btn.dataset.stopIndex].id));
      });
    }
  }
  // Random crossfade hero city carousel (auto-rotates every 6s, click badge to pick city)
  const heroEl=root.querySelector('.home-hero');
  if(heroEl && heroSlides.length>1){
    const layerA=heroEl.querySelector('[data-hero-layer="a"]');
    const layerB=heroEl.querySelector('[data-hero-layer="b"]');
    const cityBtn=heroEl.querySelector('.home-hero-city-btn');
    const cityTxt=heroEl.querySelector('[data-hero-city]');
    const placeTxt=heroEl.querySelector('[data-hero-place]');
    const nextBtn=heroEl.querySelector('[data-hero-next]');
    let showingA=true;
    let currentCity=heroEl.dataset.heroCityCurrent || '';
    let deck=[];
    const nextSlide=()=>{
      if(!deck.length){
        deck=[...heroSlides].sort(()=>Math.random()-0.5);
        if(deck[0]?.city===currentCity && deck.length>1)deck.push(deck.shift());
      }
      return deck.shift();
    };
    const showSlide=slide=>{
      if(!slide || !heroEl.isConnected || !layerA || !layerB)return;
      currentCity=slide.city;
      const incoming=showingA?layerB:layerA;
      const outgoing=showingA?layerA:layerB;
      const src=`/js/place-media/${slide.file}.jpg`;
      const apply=()=>{
        if(!heroEl.isConnected)return;
        incoming.src=src;
        incoming.classList.add('is-active');
        incoming.classList.remove('is-standby');
        outgoing.classList.remove('is-active');
        outgoing.classList.add('is-standby');
        showingA=!showingA;
        if(cityBtn)cityBtn.dataset.homeCity=slide.city;
        if(cityTxt)cityTxt.textContent=slide.city;
        if(placeTxt)placeTxt.textContent=slide.place;
      };
      const pre=new Image();
      pre.onload=apply;
      pre.onerror=apply;
      pre.src=src;
    };
    let heroTimer=setInterval(()=>{
      if(!heroEl.isConnected){clearInterval(heroTimer);return;}
      if(document.hidden || document.body.dataset.page!=='home')return;
      showSlide(nextSlide());
    },6000);
    nextBtn?.addEventListener('click',ev=>{
      ev.stopPropagation();
      clearInterval(heroTimer);
      showSlide(nextSlide());
      heroTimer=setInterval(()=>{
        if(!heroEl.isConnected){clearInterval(heroTimer);return;}
        if(document.hidden || document.body.dataset.page!=='home')return;
        showSlide(nextSlide());
      },6000);
    });
  }
  root.onclick=event=>{
    const d=event.target.closest('button')?.dataset;if(!d)return;
    if(d.sx)explore(d.sx);
    if(d.homeCity)fillHomeCity(d.homeCity);
    if(d.themeId)show('routes',Number(d.themeId)===theme?null:Number(d.themeId));
    if(d.use)use(ideas[d.use]);
    if(d.like){
      if(!account)return authDialog();
      const title=ideas[d.like].title;
      favorites.has(title)?favorites.delete(title):favorites.add(title);
      try{localStorage.setItem(key,JSON.stringify([...favorites]));}catch{notify('当前浏览器无法保存收藏。');}
      const pos=list.scrollLeft;show(mode,theme,false);list.scrollLeft=pos;
    }
  };
  root.querySelector('.sx-ask').onsubmit=event=>{
    event.preventDefault();const text=event.target.querySelector('input').value.trim();if(text)send(text);
  };
  form.elements.city.oninput=()=>{clearTimeout(timer);++epoch;timer=setTimeout(()=>{if(weather.isConnected){forecast();show(mode,theme,false);}},600);};
  form.elements.startDate.onchange=()=>forecast();
  prep();show(mode,theme,false);forecast();
  return explore;
}

