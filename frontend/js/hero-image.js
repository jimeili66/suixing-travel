const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.city,context.date,context.destination,context.stopId,context.version,context.loadEpoch]):null;
const preferenceKey=context=>`suixing:hero-pattern:${JSON.stringify([context.accountId,context.tripId,context.city,context.destination])}`;

export function heroDestination(dashboard){
  return {date:dashboard?.day?.date,destination:dashboard?.trip?.city || null,stopId:null};
}

const ALLOWED_HERO_SOURCES={
  'Pexels':{hosts:['www.pexels.com'],license:'https://www.pexels.com/license/',path:/^\/photo\/(?:[a-z0-9-]+-)?\d+\/$/},
  'Unsplash':{hosts:['unsplash.com','images.unsplash.com'],license:'https://unsplash.com/license',path:/^\/(?:photos\/|photo-)/},
  'Pixabay':{hosts:['pixabay.com'],license:'https://pixabay.com/service/license-summary/',path:/^\/(?:[a-z]{2}\/)?photos\//},
  'Wikimedia Commons':{hosts:['commons.wikimedia.org','upload.wikimedia.org'],license:'https://commons.wikimedia.org/wiki/Commons:Licensing',path:/^\/(?:wiki\/File:|wikipedia\/commons\/)/},
  '维基百科':{hosts:['zh.wikipedia.org','en.wikipedia.org'],license:'https://creativecommons.org/licenses/by-sa/4.0/',path:/^\/wiki\//},
  '百度百科':{hosts:['baike.baidu.com'],license:'https://baike.baidu.com/',path:/^\/item\//},
  '携程旅行':{hosts:['you.ctrip.com'],license:'https://you.ctrip.com/',path:/^\/.+/},
  '马蜂窝':{hosts:['www.mafengwo.cn'],license:'https://www.mafengwo.cn/',path:/^\/.+/},
  'Trip.com':{hosts:['www.trip.com'],license:'https://www.trip.com/',path:/^\/.+/},
};

export function validateHeroImage(value,context){
  const rule=ALLOWED_HERO_SOURCES[value?.sourceName];
  if(value?.status!=='AVAILABLE' || value.city!==context?.city || !rule || value.licenseUrl!==rule.license)return null;
  if(context.date && (value.date!==context.date || value.destination!==context.destination || value.stopId!==context.stopId))return null;
  const prefix=`/api/trips/${encodeURIComponent(context.tripId)}/hero-image/file/`;
  const suffix=context.date?`?date=${encodeURIComponent(context.date)}`:'';
  if(typeof value.imageUrl!=='string' || !value.imageUrl.startsWith(prefix) || !value.imageUrl.endsWith(suffix) || !/^[a-f0-9]{64}$/.test(value.imageUrl.slice(prefix.length,suffix?-suffix.length:undefined)))return null;
  try{
    const url=new URL(value.sourceUrl);
    if(url.protocol!=='https:' || !rule.hosts.includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash || !rule.path.test(url.pathname))return null;
    return {imageUrl:value.imageUrl,sourceUrl:url.href,licenseUrl:value.licenseUrl,sourceName:value.sourceName,city:value.city,destination:value.destination,date:value.date,stopId:value.stopId,subject:typeof value.subject==='string'?value.subject.slice(0,160):'',fetchedAt:value.fetchedAt};
  }catch{return null;}
}

// The server owns photo validation and caching. The browser only loads this trip's
// authenticated local JPEG; it never receives a provider key or remote image URL.
export function loadHeroImage(url,{signal,ImageClass=globalThis.Image}={}){
  return new Promise((resolve,reject)=>{
    const image=new ImageClass();let settled=false;
    const finish=(error)=>{
      if(settled)return;settled=true;clearTimeout(timer);image.onload=null;image.onerror=null;signal?.removeEventListener('abort',abort);
      if(error){image.removeAttribute('src');reject(error);}else resolve(image);
    };
    const abort=()=>finish(new DOMException('Cancelled','AbortError'));
    const timer=setTimeout(()=>finish(new Error('Image timeout')),15000);
    image.alt='';image.setAttribute('aria-hidden','true');image.referrerPolicy='no-referrer';image.decoding='async';
    image.onload=async()=>{try{await image.decode?.();if(!image.naturalWidth || !image.naturalHeight)throw new Error('Empty image');finish();}catch(error){finish(error);}};
    image.onerror=()=>finish(new Error('Image unavailable'));
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    image.src=url;
  });
}

export function createHeroImage({getContext,request,onChange,loadImage=loadHeroImage,storage}={}){
  let sequence=0,active=null,lastIdentity=null;
  const preferences=new Map();
  const publish=(status,message,extra={})=>onChange?.({status,message,pending:false,...extra});
  function preferred(context){
    const key=preferenceKey(context);
    if(preferences.has(key))return preferences.get(key);
    try{return storage?.getItem(key)==='true';}catch{return false;}
  }
  function setPreferred(context,value){
    const key=preferenceKey(context);preferences.set(key,value);
    try{if(value)storage?.setItem(key,'true');else storage?.removeItem(key);}catch{}
  }
  function invalidate(){
    ++sequence;active?.controller.abort();active=null;lastIdentity=null;
    publish('IDLE','');
  }
  async function run(refresh=false){
    const context=getContext();if(!context || active)return false;
    const snapshot={...context},key=identity(snapshot);
    if(!refresh && key===lastIdentity)return false;
    lastIdentity=key;
    if(!refresh && preferred(snapshot)){publish('ORIGINAL','已使用原底纹');return true;}
    if(refresh)setPreferred(snapshot,false);
    const controller=new AbortController(),token=++sequence;
    active={controller,token};
    const current=()=>token===sequence && !controller.signal.aborted && key===identity(getContext());
    publish('LOADING',refresh?'正在更新城市地标…':`正在查找${snapshot.city}地标照片…`,{pending:true});
    const timeout=setTimeout(()=>controller.abort(),45000);
    try{
      const path=`/trips/${encodeURIComponent(snapshot.tripId)}/hero-image`;
      const dateFields=snapshot.date?{date:snapshot.date}:{};
      let result=refresh?await request(`${path}/search`,{method:'POST',body:{expectedVersion:snapshot.version,refresh:true,...dateFields},signal:controller.signal}):await request(path+(snapshot.date?`?date=${encodeURIComponent(snapshot.date)}`:''),{method:'GET',signal:controller.signal});
      if(!current())return false;
      if(result?.city!==snapshot.city)throw new Error('Unexpected city');
      if(!refresh && result.status==='NOT_SEARCHED'){
        result=await request(`${path}/search`,{method:'POST',body:{expectedVersion:snapshot.version,refresh:false,...dateFields},signal:controller.signal});
        if(!current())return false;
      }
      if(result?.city!==snapshot.city)throw new Error('Unexpected city');
      if(result.status==='NOT_FOUND' || result.status==='NOT_SEARCHED'){
        publish('NOT_FOUND',`未找到${snapshot.destination || snapshot.city}的可用照片，保留原底纹`);return true;
      }
      const metadata=validateHeroImage(result,snapshot);if(!metadata)throw new Error('Invalid photo metadata');
      const image=await loadImage(metadata.imageUrl,{signal:controller.signal});
      if(!current())return false;
      publish('AVAILABLE',`城市地标 · ${metadata.subject || snapshot.city}`,{image,metadata});return true;
    }catch{
      // Provider details are deliberately not rendered. All failures are local to
      // this decorative feature and leave the itinerary and weather untouched.
      if(token===sequence && key===identity(getContext()))publish('ERROR','景点照片暂不可用，保留原底纹；可稍后更新');
      return false;
    }finally{clearTimeout(timeout);if(active?.token===token)active=null;}
  }
  return {
    load:()=>run(false),refresh:()=>run(true),invalidate,
    restore(){const context=getContext();if(!context)return;setPreferred(context,true);invalidate();lastIdentity=identity(context);publish('ORIGINAL','已使用原底纹');},
  };
}

export function renderHeroImage(root,update){
  if(!root)return;
  let layer=root.querySelector('.hero-photo');
  if(!layer){layer=root.ownerDocument.createElement('div');layer.className='hero-photo';layer.setAttribute('aria-hidden','true');root.prepend(layer);}
  let toolbar=root.querySelector('.hero-photo-tools');
  if(!toolbar){
    toolbar=root.ownerDocument.createElement('div');toolbar.className='hero-photo-tools';
    toolbar.innerHTML='<span class="hero-photo-status" role="status" aria-live="polite"></span><span class="hero-photo-sources"></span><div class="hero-photo-actions"><button type="button" data-action="hero-image-refresh">更新背景</button><button type="button" data-action="hero-image-restore">恢复底纹</button></div>';
    root.append(toolbar);
  }
  const available=update.status==='AVAILABLE' && update.image && update.metadata;
  layer.replaceChildren(...(available?[update.image]:[]));
  root.classList.toggle('has-hero-photo',!!available);
  toolbar.hidden=update.status==='IDLE';
  toolbar.querySelector('.hero-photo-status').textContent=update.message || '';
  const sources=toolbar.querySelector('.hero-photo-sources');sources.replaceChildren();
  if(available){
    for(const [label,url] of [[`照片 · ${update.metadata.sourceName || '公开来源'}`,update.metadata.sourceUrl],['使用许可',update.metadata.licenseUrl]]){
      const link=root.ownerDocument.createElement('a');link.textContent=label;link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.referrerPolicy='no-referrer';sources.append(link);
    }
  }
  toolbar.querySelector('[data-action="hero-image-refresh"]').disabled=!!update.pending;
  const restore=toolbar.querySelector('[data-action="hero-image-restore"]');restore.disabled=update.status==='ORIGINAL';
}
