import {api} from './api.js?v=6';
import {escapeHTML as e} from './render.js?v=conditions-3';
import {attachPoiAutocomplete} from './poi-search.js?v=1';

export function bindRouteEntry(root,form,{dialog,closeDialog,pending,notify,previousForm,owner,active,open}){
  const {placeName:input,guideText,city,address,lat,lon}=form.elements;
  const list=form.querySelector('[data-places]');
  const label=form.querySelector('.home-plan-submit span');
  form.routeOwner=owner;
  const restore=previousForm && previousForm.routeOwner===owner;
  const places=form.routePlaces=restore ? previousForm.routePlaces || [] : [];
  if(restore)guideText.value=previousForm.elements.guideText.value;
  function render(){
    list.innerHTML=places.map(({name},i)=>`<button type="button" data-remove="${i}" aria-label="移除${e(name)}">${e(name)} ×</button>`).join('');
  }
  render();
  list.onclick=event=>{
    const btn=event.target.closest('[data-remove]');
    if(btn){places.splice(Number(btn.dataset.remove),1);render();}
  };
  let cleanup;
  function suggest(){
    cleanup?.();
    form.querySelector('.poi-suggest-list').hidden=true;
    cleanup=attachPoiAutocomplete(root,{city:city.value.trim(),request:api});
  }
  const clearGeo=()=>{address.value=lat.value=lon.value='';};
  input.addEventListener('input',clearGeo);
  city.addEventListener('input',()=>{
    clearGeo();
    if(!form.querySelector('[data-pick-box]').hidden)suggest();
  });
  function add(){
    const name=input.value.trim();
    if(!name)throw new Error('请先输入景点名称');
    if(places.length>=20)throw new Error('最多添加 20 个地点');
    if(places.some(p=>p.name.toLowerCase()===name.toLowerCase()))throw new Error('已经添加过这个地点');
    places.push({name,address:address.value.slice(0,200),lat:lat.value?Number(lat.value):null,lon:lon.value?Number(lon.value):null});
    input.value='';
    clearGeo();
    suggest();
    render();
    input.focus();
  }
  const addButton=form.querySelector('[data-add-place]');
  addButton.onclick=()=>{try{add();}catch(err){notify(err.message);}};
  input.addEventListener('keydown',ev=>{
    if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();addButton.click();}
  });
  function switchMode(mode){
    form.querySelector('[data-import-box]').hidden=mode!=='IMPORT';
    form.querySelector('[data-pick-box]').hidden=mode!=='PICKS';
    label.textContent={VISITOR:'开始规划',IMPORT:'解析攻略',PICKS:'规划路线'}[mode];
    if(mode==='PICKS')suggest();
    else cleanup?.();
  }
  async function preview(mode,trip){
    const body={trip};
    if(mode==='PICKS'){
      if(input.value.trim())add();
      if(!places.length)throw new Error('请至少添加一个景点');
      body.places=places;
    }else{
      body.text=guideText.value.trim();
      if(body.text.length<6)throw new Error('请粘贴至少 6 个字的攻略');
    }
    label.textContent='规划中…';
    let result;
    try{result=await api('/home/routes/preview',{method:'POST',body});}
    finally{switchMode(mode);}
    if(!active())return;
    const days=result.days.map(d=>`<section class="route-preview"><strong>${e(d.date)}</strong>
      ${d.stops.map(s=>`${s.gap?`<small>${s.estimated?'交通待核实，预留':'交通与缓冲 '}${s.gap} 分钟</small>`:''}
        <p><b>${e(s.start)} – ${e(s.end)}</b> ${e(s.title)}</p>`).join('')}</section>`).join('');
    dialog(trip.city+' · 路线预览',`<p>${e(result.summary)}</p>${days}
      <p class="form-note">${e(trip.startDate)} 至 ${e(trip.endDate)} · 未列出的日期将留空。预览有效期 15 分钟，确认后另建行程，已有行程不变。</p>
      <div class="dialog-actions"><button class="primary-btn" data-confirm-route>确认新建行程</button><button data-close>返回修改</button></div>`,el=>{
      el.querySelector('[data-confirm-route]').onclick=()=>pending(el,async()=>{
        const saved=await api('/home/routes/'+encodeURIComponent(result.token)+'/confirm',{method:'POST'});
        closeDialog();
        await open(saved);
      });
    });
  }
  return {switchMode,preview};
}
