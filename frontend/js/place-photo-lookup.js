// Load only visible cards and coalesce detail/card lookups for the same stop.
const loadedPhotos=new WeakMap();
export const loadedPlacePhoto=image=>image && loadedPhotos.get(image);

export function mountPlacePhotoLookup({request,context,root=document,onPhoto}){
  const pending=new Map(),queued=new Set();
  let active=0,scheduled=false;
  const observe=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting)continue;
      observe.unobserve(target);
      queued.add(target);
    }
    pump();
  },{rootMargin:'120px'});

  function shared(path,key){
    const found=pending.get(key);
    if(found && found.expires>Date.now())return found.promise;
    const value={expires:Infinity};
    value.promise=request(path).catch(()=>({status:'UNAVAILABLE'})).then(result=>{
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

  function pump(){
    while(active<3 && queued.size){
      const [node]=queued;queued.delete(node);
      const id=node.dataset.photoLookup,ctx=context();
      if(!ctx || !id || !node.isConnected || node.dataset.photoRequested)continue;
      node.dataset.photoRequested='true';
      const path=`/trips/${encodeURIComponent(ctx.tripId)}/stops/${encodeURIComponent(id)}/photo`;
      const key=JSON.stringify([ctx.accountId,ctx.tripId,ctx.version,id]);
      const label=node.querySelector('[data-photo-label]');
      if(!label)continue;
      label.textContent='正在查找实景照片…';
      ++active;
      shared(path,key).then(photo=>{
        const now=context();
        if(!node.isConnected || !now || ctx.accountId!==now.accountId || ctx.tripId!==now.tripId || ctx.version!==now.version)return;
        const valid=photo?.status==='AVAILABLE' && /^[a-f0-9]{64}$/.test(photo.imageId)
          && photo.src===`/api${path}/${photo.imageId}`
          && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/i.test(photo.sourceUrl)
          && /^https:\/\/creativecommons\.org\/(licenses\/by(?:-sa)?|publicdomain\/zero)\/[1-4]\.0\/$/.test(photo.licenseUrl);
        if(!valid){label.textContent=photo?.status==='UNAVAILABLE'?'实景照片暂时无法加载':'暂无实景照片';return;}
        const frame=node.querySelector('.place-photo-frame'),empty=label.parentElement;
        if(!frame || !empty)return;
        const img=root.createElement('img');
        img.dataset.placePhoto='true';img.alt=`${photo.label || '地点'}实景照片`;img.decoding='async';
        const credit=root.createElement('figcaption');
        function link(text,url){
          const a=root.createElement('a');a.textContent=text;a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;
        }
        credit.append(link(photo.author || 'Wikimedia Commons',photo.sourceUrl),' · ',link(photo.license || '使用许可',photo.licenseUrl));
        img.addEventListener('load',()=>{
          empty.hidden=true;
          loadedPhotos.set(img,photo);
          if(node.isConnected)onPhoto?.(photo,ctx,id);
        },{once:true});
        img.addEventListener('error',()=>{label.textContent='实景照片加载失败';},{once:true});
        frame.prepend(img);node.append(credit);img.src=photo.src;
      }).catch(()=>{if(node.isConnected)label.textContent='实景照片暂时无法加载';}).finally(()=>{--active;pump();});
    }
  }

  function scan(){for(const node of root.querySelectorAll('[data-photo-lookup]:not([data-photo-requested])'))observe.observe(node);}
  new MutationObserver(changes=>{
    for(const change of changes)for(const node of change.removedNodes){
      if(node.nodeType!==1 || node.isConnected)continue;
      if(node.matches('[data-photo-lookup]'))observe.unobserve(node);
      for(const child of node.querySelectorAll('[data-photo-lookup]'))observe.unobserve(child);
    }
    if(scheduled || !changes.some(change=>[...change.addedNodes].some(node=>node.nodeType===1
      && (node.matches('[data-photo-lookup]') || node.querySelector('[data-photo-lookup]')))))return;
    scheduled=true;queueMicrotask(()=>{scheduled=false;scan();});
  }).observe(root.body,{subtree:true,childList:true});
  scan();
}
