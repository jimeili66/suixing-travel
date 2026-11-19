import {photoForPlace} from './place-media.js?v=saved-place-photo-1';

export function coverWheelTarget(wheel,strip){
  const {deltaY,deltaX=0,deltaMode=0,ctrlKey,shiftKey}=wheel;
  if(ctrlKey || shiftKey || !deltaY || Math.abs(deltaX)>=Math.abs(deltaY))return null;
  const {scrollLeft,scrollWidth,clientWidth}=strip;
  const max=scrollWidth-clientWidth;
  if(max<=1 || (deltaY<0 && scrollLeft<=0.5) || (deltaY>0 && scrollLeft>=max-0.5))return null;
  const pixels=deltaY*(deltaMode===1?16:deltaMode===2?clientWidth:1);
  return Math.max(0,Math.min(max,scrollLeft+pixels));
}

export function coverGalleryEntries(dashboard, discovered=new Map()){
  const seen=new Set();
  return (dashboard?.stops || []).flatMap((stop,index)=>{
    const id=String(stop.id ?? '');
    const photo=photoForPlace(stop,dashboard?.trip?.city) || discovered.get(id);
    if(!id || !photo || seen.has(photo.src))return [];
    seen.add(photo.src);
    return [{id,title:stop.title || stop.place?.name || photo.label,number:index+1,photo}];
  });
}

export function mountCoverGallery(cover){
  const stage=cover.querySelector('.lede-main');
  const gallery=cover.querySelector('[data-cover-gallery]');
  const strip=gallery.querySelector('[data-cover-photos]');
  const back=gallery.querySelector('[data-cover-city]');
  const layer=stage.querySelector('[data-cover-scene]');
  const caption=stage.querySelector('[data-cover-caption]');
  const label=caption.querySelector('h2');
  const info=caption.querySelector('[data-cover-label]');
  const credit=caption.querySelector('[data-cover-credit]');
  const license=caption.querySelector('[data-cover-license]');
  const status=gallery.querySelector('[data-cover-status]');
  const doc=cover.ownerDocument;
  const win=doc.defaultView;
  let entries=new Map(),known=new Map(),dashboard=null,contextKey=null,selected=null,sequence=0,flight=null,stripKey='';

  function updateSelection(){
    for(const item of strip.querySelectorAll('button')){
      item.setAttribute('aria-pressed',String(item.dataset.coverStop===selected));
    }
  }
  function clear({restoreFocus=false}={}){
    const previous=selected;
    ++sequence;
    flight?.cancel();flight=null;selected=null;
    layer.replaceChildren();
    caption.hidden=true;back.hidden=true;status.textContent='';
    cover.classList.remove('cover-gallery-expanded');
    updateSelection();
    if(restoreFocus && previous){
      [...strip.children].find(node=>node.dataset.coverStop===previous)?.focus({preventScroll:true});
    }
  }
  function sync(){
    const list=coverGalleryEntries(dashboard,known);
    entries=new Map(list.map(entry=>[entry.id,entry]));
    if(selected && !entries.has(selected))clear();
    const key=JSON.stringify(list.map(({id,title,number,photo})=>[id,title,number,photo.src]));
    gallery.hidden=list.length===0;
    if(stripKey===key)return;
    stripKey=key;
    const existing=new Map([...strip.children].map(node=>[node.dataset.coverStop,node]));
    const focused=doc.activeElement?.dataset?.coverStop;
    strip.replaceChildren(...list.map(entry=>{
      const item=existing.get(entry.id) || doc.createElement('button');
      item.type='button';item.dataset.coverStop=entry.id;item.className='cover-gallery-thumb';
      item.setAttribute('aria-label',`展开第 ${entry.number} 站：${entry.title}`);
      const img=doc.createElement('img');
      img.alt='';img.decoding='async';img.loading='lazy';img.src=entry.photo.src;
      const text=doc.createElement('span');
      const number=doc.createElement('small');number.textContent=String(entry.number).padStart(2,'0');
      const name=doc.createElement('b');name.textContent=entry.title;
      text.append(number,name);item.replaceChildren(img,text);
      return item;
    }));
    updateSelection();
    if(focused)[...strip.children].find(node=>node.dataset.coverStop===focused)?.focus({preventScroll:true});
  }
  async function expand(id,origin){
    const entry=entries.get(id);
    if(!entry)return;
    if(id===selected){++sequence;status.textContent='';return;}
    const token=++sequence;
    const image=doc.createElement('img');
    image.alt=entry.photo.label || entry.title;image.decoding='async';image.src=entry.photo.src;
    status.textContent='正在打开照片…';
    try{await image.decode();}catch{
      if(token===sequence)status.textContent='这张照片暂时无法打开。';
      return;
    }
    if(token!==sequence || !entries.has(id))return;
    flight?.cancel();flight=null;
    const start=origin.getBoundingClientRect();
    const stageRect=layer.getBoundingClientRect();
    layer.replaceChildren(image);
    selected=id;
    label.textContent=entry.title;
    info.textContent=`第 ${entry.number} 站${entry.photo.caption?' · '+entry.photo.caption:''}`;
    credit.href=entry.photo.sourceUrl;credit.textContent=entry.photo.author;
    license.href=entry.photo.licenseUrl;license.textContent=entry.photo.license;
    cover.classList.add('cover-gallery-expanded');
    caption.hidden=false;back.hidden=false;
    status.textContent='';
    updateSelection();
    if(!win.matchMedia('(prefers-reduced-motion: reduce)').matches && image.animate && stageRect.width && start.width){
      const animation=image.animate([
        {left:`${start.left-stageRect.left}px`,top:`${start.top-stageRect.top}px`,width:`${start.width}px`,height:`${start.height}px`,borderRadius:'12px'},
        {left:'0px',top:'0px',width:`${stageRect.width}px`,height:`${stageRect.height}px`,borderRadius:'0px'}
      ],{duration:540,easing:'cubic-bezier(.2,.72,.18,1)'});
      flight=animation;
      animation.finished.then(()=>{if(flight===animation)flight=null;}).catch(()=>{});
    }
  }
  strip.addEventListener('wheel',event=>{
    if(!event.cancelable || event.defaultPrevented)return;
    const target=coverWheelTarget(event,strip);
    if(target===null)return;
    event.preventDefault();
    strip.scrollLeft=target;
  },{passive:false});

  gallery.addEventListener('click',event=>{
    const item=event.target.closest('[data-cover-stop]');
    if(item){void expand(item.dataset.coverStop,item);return;}
    if(event.target.closest('[data-cover-city]'))clear({restoreFocus:true});
  });

  return {
    update(value,userId){
      const key=value?JSON.stringify([userId,value.trip.id,value.day.date,value.trip.version]):null;
      if(key!==contextKey){contextKey=key;known.clear();clear();}
      dashboard=value;sync();
    },
    addPhoto(photo,ctx,id){
      if(!dashboard || contextKey!==JSON.stringify([ctx.accountId,ctx.tripId,dashboard.day.date,ctx.version])
        || !dashboard.stops.some(stop=>String(stop.id)===id))return;
      known.set(id,photo);sync();
    },
    reset(){this.update(null);},
    showCity(){clear();}
  };
}
