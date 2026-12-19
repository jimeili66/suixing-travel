// Check the rendered timeline in two passes and share requests between cards and details.
const loadedPhotos=new WeakMap();
export const loadedPlacePhoto=image=>image && loadedPhotos.get(image);

const TRUSTED_PHOTO_SOURCES=[
  {source:/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i,license:/^https:\/\/creativecommons\.org\/(licenses\/by(?:-sa)?|publicdomain\/zero)\/[1-4]\.0\/$/},
  {source:/^https:\/\/baike\.baidu\.com\/(?:item|subview|view)\//i,license:/^https:\/\/baike\.baidu\.com\/?$/i},
  {source:/^https:\/\/(?:www\.|ditu\.)?amap\.com\//i,license:/^https:\/\/(?:www\.|ditu\.)?amap\.com\/?$/i},
];

export function isValidPlacePhoto(photo,path){
  return Boolean(
    photo?.status==='AVAILABLE'
    && /^[a-f0-9]{64}$/.test(photo.imageId)
    && photo.src===`/api${path}/${photo.imageId}`
    && TRUSTED_PHOTO_SOURCES.some(rule=>rule.source.test(photo.sourceUrl || '') && rule.license.test(photo.licenseUrl || ''))
  );
}

export function mountPlacePhotoLookup({request,context,root=document,onPhoto}){
  const pending=new Map(),queued=new Set(),rechecks=new Set();
  let active=0,firstPassActive=0;

  function lookupLimit(){
    const connection=root.defaultView?.navigator?.connection;
    if(connection?.saveData || ['slow-2g','2g'].includes(connection?.effectiveType))return 2;
    if(connection?.effectiveType==='3g')return 3;
    return connection?.effectiveType==='4g'?6:5;
  }

  function shared(path,key){
    const found=pending.get(key);
    if(found && found.expires>Date.now())return found.promise;
    const value={expires:Infinity};
    value.promise=request(path).catch(error=>({
      status:'UNAVAILABLE',rechecked:[401,403,404,429].includes(error?.status),
    })).then(result=>{
      value.expires=Date.now()+(result?.status==='AVAILABLE'?3600_000:120_000);
      if(pending.size>160){
        for(const [id,entry] of pending){
          if(entry.expires!==Infinity)pending.delete(id);
          if(pending.size<=120)break;
        }
      }
      return result;
    });
    pending.set(key,value);
    return value.promise;
  }

  function current({node,ctx}){
    const now=context();
    return node.isConnected && now && ctx.accountId===now.accountId && ctx.tripId===now.tripId && ctx.version===now.version;
  }

  function newJob(node){
    const id=node.dataset.photoLookup,ctx=context();
    if(!ctx || !id || !node.isConnected || node.dataset.photoRequested)return null;
    const label=node.querySelector('[data-photo-label]');
    if(!label)return null;
    node.dataset.photoRequested='true';
    const path=`/trips/${encodeURIComponent(ctx.tripId)}/stops/${encodeURIComponent(id)}/photo`;
    return {node,id,ctx,label,path};
  }

  async function showPhoto(job,photo){
    const {node,ctx,id,label}=job;
    const frame=node.querySelector('.place-photo-frame'),empty=label.parentElement;
    if(!frame || !empty)return true;
    const img=root.createElement('img');
    img.dataset.placePhoto='true';img.alt=`${photo.label || '地点'}实景照片`;img.decoding='async';img.hidden=true;
    const credit=root.createElement('figcaption');
    function link(text,url){
      const a=root.createElement('a');a.textContent=text;a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;
    }
    if(photo.caption)credit.append(`${photo.caption} · `);
    credit.append(link(photo.author || '公开来源',photo.sourceUrl),' · ',link(photo.license || '使用许可',photo.licenseUrl));
    frame.prepend(img);
    img.src=job.failedImageId===photo.imageId?`${photo.src}?loadRetry=1`:photo.src;
    let timer;
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),12_000);});
    const loaded=await Promise.race([img.decode().then(()=>true,()=>false),timeout]).finally(()=>clearTimeout(timer));
    if(!loaded || !current(job)){
      img.removeAttribute('src');
      img.remove();
      return false;
    }
    img.hidden=false;empty.hidden=true;
    if(node.classList?.contains('place-photo-detail')){
      node.style?.setProperty('--detail-backdrop',`url("${String(img.currentSrc || img.src || '').replace(/"/g,'\\"')}")`);
    }
    node.append(credit);
    loadedPhotos.set(img,photo);
    onPhoto?.(photo,ctx,id);
    return true;
  }

  async function run(job,recheck){
    const {ctx,id,path,label}=job;
    label.textContent=recheck?'正在补查实景照片…':'正在查找实景照片…';
    const key=JSON.stringify([ctx.accountId,ctx.tripId,ctx.version,id,recheck,job.failedImageId]);
    const retryQuery=job.failedImageId?`?recheck=true&failedImageId=${job.failedImageId}`:'?recheck=true';
    const photo=await shared(recheck?`${path}${retryQuery}`:path,key);
    if(!current(job))return;
    if(isValidPlacePhoto(photo,path)){
      if(await showPhoto(job,photo)){
        if(recheck){
          // A future render should reuse the recovered image, not the first miss.
          const firstKey=JSON.stringify([ctx.accountId,ctx.tripId,ctx.version,id,false,null]);
          pending.set(firstKey,{expires:Date.now()+3600_000,promise:Promise.resolve(photo)});
        }
        return;
      }
      if(!current(job))return;
      if(!recheck)rechecks.add({...job,failedImageId:photo.imageId});
      else label.textContent='实景照片暂时无法加载';
    }else if(!recheck && !photo?.rechecked)rechecks.add(job);
    else label.textContent=photo?.status==='NOT_FOUND'?'暂无实景照片':'实景照片暂时无法加载';
  }

  function pump(){
    while(active<lookupLimit()){
      const recheck=queued.size===0;
      if(recheck && (firstPassActive || !rechecks.size))return;
      const queue=recheck?rechecks:queued;
      const [entry]=queue;queue.delete(entry);
      const job=recheck?entry:newJob(entry);
      if(!job || !current(job))continue;
      ++active;
      if(!recheck)++firstPassActive;
      run(job,recheck).catch(()=>{
        if(current(job))job.label.textContent='实景照片暂时无法加载';
      }).finally(()=>{
        --active;
        if(!recheck)--firstPassActive;
        pump();
      });
    }
  }

  function queueExistingFailure(node,img){
    if(!node || !node.dataset.photoExisting)return;
    const job=newJob(node);
    if(!job)return;
    const imageId=node.dataset.photoImageId;
    img.remove();
    node.querySelector('figcaption')?.remove();
    job.label.parentElement.hidden=false;
    rechecks.add({...job,failedImageId:/^[a-f0-9]{64}$/.test(imageId)?imageId:undefined});
  }

  function scan(){
    for(const node of root.querySelectorAll('[data-photo-lookup]:not([data-photo-requested])')){
      if(!node.dataset.photoExisting){queued.add(node);continue;}
      const img=node.querySelector('[data-place-photo]');
      if(img?.complete && !img.naturalWidth)queueExistingFailure(node,img);
    }
    pump();
  }
  root.addEventListener?.('error',({target})=>{
    if(!target.matches?.('[data-place-photo]'))return;
    queueExistingFailure(target.closest('[data-photo-lookup]'),target);
    pump();
  },true);
  new root.defaultView.MutationObserver(changes=>{
    if(changes.some(change=>[...change.addedNodes].some(node=>node.nodeType===1
      && (node.matches('[data-photo-lookup]') || node.querySelector('[data-photo-lookup]')))))scan();
  }).observe(root.body,{subtree:true,childList:true});
  scan();
}
