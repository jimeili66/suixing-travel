const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function scheduleWindow(dashboard,now=Date.now()){
  const preview=dashboard?.preview?.mode==='TIME_PREVIEW';
  const at=preview?Date.parse(dashboard.preview.at):Number(now),end=Date.parse(dashboard?.day?.endAt);
  if(!Number.isFinite(at) || !Number.isFinite(end))return {expired:false};
  return {expired:at>=end,mode:preview?'PREVIEW':'LIVE',at,end,
    currentLabel:localDate.format(new Date(at)),endLabel:localDate.format(new Date(end))};
}

export function renderScheduleWindow(dashboard,{root=document,now=Date.now()}={}){
  const state=scheduleWindow(dashboard,now),existing=root.querySelector('#scheduleExpiredNotice');
  const next=root.querySelector('.now-next .v'),expiredNext=root.querySelector('.next-stop-expired');
  if(next)next.hidden=state.expired;
  if(expiredNext)expiredNext.hidden=!state.expired;
  if(!state.expired){existing?.remove();return state;}
  let notice=existing;
  if(!notice){
    notice=root.createElement('section');notice.id='scheduleExpiredNotice';notice.className='schedule-expired-notice';notice.setAttribute('role','alert');
    notice.innerHTML='<div><strong>已超过预设行程时间，请先重新设置时间。</strong><p><span data-expired-current></span><span data-expired-end></span></p></div><div class="schedule-expired-actions"><button type="button" data-action="reset-time">重新设置时间</button><button type="button" data-action="trips">切换行程</button></div>';
    const cover=root.querySelector('#today');if(!cover)return state;
    cover.before(notice);
  }
  const current=notice.querySelector('[data-expired-current]'),end=notice.querySelector('[data-expired-end]');
  const currentText=`${state.mode==='PREVIEW'?'模拟北京时间':'当前北京时间'}：${state.currentLabel}`;
  const endText=`预设结束：${state.endLabel}`;
  if(current.textContent!==currentText)current.textContent=currentText;
  if(end.textContent!==endText)end.textContent=endText;
  const name=root.querySelector('.now-name'),sub=root.querySelector('.now-sub');
  if(name)name.textContent='已超过预设时间';
  if(sub)sub.textContent='请先重新设置日期和时间，再继续规划。';
  const clockLabel=root.querySelector('.now-top em');
  if(clockLabel)clockLabel.textContent='预设时间已过';
  root.querySelectorAll('.ruler .stop.now').forEach(node=>{node.classList.remove('now');const status=node.querySelector('.s');if(status)status.textContent='时间待重设';});
  root.querySelectorAll('.integration-timeline .row.now').forEach(node=>{
    node.classList.remove('now');node.querySelectorAll('.t em,.state b').forEach(status=>{status.textContent='时间待重设';});
  });
  root.querySelectorAll('.now-bar i.on').forEach(node=>node.classList.remove('on'));
  return state;
}
