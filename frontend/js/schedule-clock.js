const localClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});

export function scheduleAt(dashboard,now=Date.now()){
  if(!dashboard || dashboard.preview?.mode==='TIME_PREVIEW')return dashboard;
  const parts=Object.fromEntries(localClock.formatToParts(new Date(now)).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  const actualDate=`${parts.year}-${parts.month}-${parts.day}`,date=dashboard.day.date;
  const demo=dashboard.trip?.dataMode==='DEMO';
  const scheduleExpired=Number(now)>=Date.parse(dashboard.day.endAt);
  const at=demo && !scheduleExpired?Date.parse(`${date}T${parts.hour}:${parts.minute}:${parts.second}+08:00`):Number(now);
  const stops=[...(dashboard.stops || [])].sort((a,b)=>a.order-b.order).map(stop=>{
    const start=Date.parse(stop.plannedStartAt),end=Date.parse(stop.forecastEndAt || stop.plannedEndAt);
    const status=stop.status==='SKIPPED'?'SKIPPED':scheduleExpired || at>=end?'COMPLETED':at>=start && at<end?'IN_PROGRESS':'PLANNED';
    return {...stop,status,scheduleExpired,recordedStatus:stop.recordedStatus || stop.status,clockAligned:true,
      // These are planned time slots, not confirmations of an actual visit.
      actualStartAt:null,actualEndAt:null,remainingMinutes:status==='IN_PROGRESS'?Math.max(0,Math.ceil((end-at)/60000)):null};
  });
  const active=stops.filter(stop=>stop.status!=='SKIPPED');
  const current=active.find(stop=>stop.status==='IN_PROGRESS') || null;
  const next=active.find(stop=>stop.status==='PLANNED' && (!current || stop.order>current.order)) || null;
  const phase=!active.length?'EMPTY':current?'ACTIVE':!next?'FINISHED':active.some(stop=>stop.status==='COMPLETED')?'BETWEEN_STOPS':'BEFORE_START';
  const mode=actualDate===date?'TODAY':demo && !scheduleExpired?'SELECTED_DAY':actualDate<date?'UPCOMING':'PAST';
  return {...dashboard,stops,current,next,clockReference:{mode,date,phase}};
}

export function scheduleStatus(stop){
  if(!stop.clockAligned)return null;
  if(stop.scheduleExpired && stop.status==='COMPLETED' && stop.recordedStatus==='IN_PROGRESS')return '时间待重设';
  return {PLANNED:'待到时段',IN_PROGRESS:'当前时段',COMPLETED:'已过时段',SKIPPED:'已跳过'}[stop.status] || stop.status;
}
