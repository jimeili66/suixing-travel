export function expandPlacePhoto(dialog, source, start){
  const win=dialog.ownerDocument.defaultView;
  const hero=dialog.querySelector('.place-photo-detail .place-photo-frame');
  if(!hero || !source?.naturalWidth || !start?.width || !start.height
    || win.matchMedia('(prefers-reduced-motion: reduce)').matches)return;

  const end=hero.getBoundingClientRect();
  if(!end.width || !end.height)return;
  const flight=dialog.ownerDocument.createElement('div');
  if(typeof flight.showPopover!=='function' || typeof flight.animate!=='function')return;
  flight.className='place-photo-flight';
  flight.setAttribute('popover','manual');
  flight.setAttribute('aria-hidden','true');
  const img=dialog.ownerDocument.createElement('img');
  img.alt='';img.src=source.currentSrc || source.src;
  flight.append(img);dialog.append(flight);
  try{flight.showPopover();}catch{flight.remove();return;}
  const geometry=(r,radius)=>({left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`,borderRadius:radius});
  const animation=flight.animate([
    {...geometry(start,'12px'),opacity:.48},
    {...geometry(end,'0px'),opacity:1,offset:.83},
    {...geometry(end,'0px'),opacity:0},
  ],{duration:485,easing:'cubic-bezier(.2,.72,.18,1)',fill:'both'});
  hero.classList.add('place-hero-arriving');
  const finish=()=>{hero.classList.remove('place-hero-arriving');flight.remove();};
  animation.finished.then(finish,finish);
  return ()=>{animation.cancel();finish();};
}
