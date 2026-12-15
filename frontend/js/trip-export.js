const clock = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const STATUS_LABELS = {PLANNED:'计划中',IN_PROGRESS:'进行中',COMPLETED:'已完成',DONE:'已完成',SKIPPED:'已跳过'};

function parseInstant(value){
  if(!value)return null;
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date:null;
}

function stopTiming(stop){
  const start=parseInstant(stop?.plannedStartAt);
  let end=parseInstant(stop?.forecastEndAt || stop?.plannedEndAt);
  if(!end && start && Number.isFinite(stop?.durationMinutes) && stop.durationMinutes>0){
    end=new Date(start.getTime()+stop.durationMinutes*60000);
  }
  const startText=start?clock.format(start):'时间待定';
  const hasEnd=Boolean(start && end && end.getTime()>start.getTime());
  const endText=hasEnd?clock.format(end):'';
  return {
    start,end:hasEnd?end:null,startText,endText,
    label:hasEnd?`${startText}–${endText}`:startText,
  };
}

function dayTimeSpan(day){
  const stops=day?.stops || [];
  const active=stops.filter(s=>s.status!=='SKIPPED');
  const pool=active.length?active:stops;
  let earliest=null,latest=null;
  for(const stop of pool){
    const timing=stopTiming(stop);
    if(timing.start && (!earliest || timing.start.getTime()<earliest.getTime()))earliest=timing.start;
    const finish=timing.end || timing.start;
    if(finish && (!latest || finish.getTime()>latest.getTime()))latest=finish;
  }
  if(earliest && latest && latest.getTime()>earliest.getTime()){
    return `${clock.format(earliest)}–${clock.format(latest)}`;
  }
  if(earliest)return clock.format(earliest);
  if(day?.startTime && day?.endTime)return `${day.startTime}–${day.endTime}`;
  return '';
}

export function tripExportText(trip, selectedDate = null) {
  const lines = [trip.title, [trip.city,trip.timezone,trip.displayLabel].filter(Boolean).join(' · ')];
  const days = (trip.days || []).filter(day=>selectedDate===null || day.date===selectedDate);
  if(selectedDate!==null && days.length===1){
    const span=dayTimeSpan(days[0]);
    const count=(days[0].stops || []).length;
    lines.push(`时间范围：${days[0].date}${span?` · ${span}`:''}${count?`（共 ${count} 站）`:''}`);
  }else if(selectedDate===null && days.length){
    const first=days[0].date,last=days[days.length-1].date;
    lines.push(`日期范围：${first===last?first:`${first} 至 ${last}`}（共 ${days.length} 天）`);
  }
  if(trip.dataMode==='DEMO')lines.push('【虚构演示数据，不用于真实导航或票务】');
  if(!days.length)lines.push('',selectedDate || '', '暂无行程安排。');
  for(const day of days){
    const span=dayTimeSpan(day);
    lines.push('',span?`${day.date}（${span}）`:day.date);
    if(!day.stops?.length)lines.push('当天暂无行程安排。');
    for(const stop of day.stops || []){
      const timing=stopTiming(stop);
      const status=STATUS_LABELS[stop.status] || stop.status || '计划中';
      lines.push(`${timing.label} ${stop.title} [${status}]${stop.timeLocked?' · 时间锁定':''}`);
    }
  }
  return lines.join('\n');
}

export function mountTripExport(element, trip, date, {clipboard=globalThis.navigator?.clipboard}={}) {
  const scope=element.querySelector('[data-export-scope]');
  const preview=element.querySelector('[data-export-preview]');
  const copy=element.querySelector('[data-export-copy]');
  const status=element.querySelector('[data-export-status]');
  let active=true, revision=0;
  const render=()=>{
    revision++;
    scope.value=scope.value==='all' || !date?'all':'day';
    preview.value=tripExportText(trip,scope.value==='day'?date:null);
    preview.scrollTop=0;
    status.textContent='';
  };
  const copyText=async()=>{
    const attempt=++revision;
    try{
      await clipboard.writeText(preview.value);
      if(active && attempt===revision)status.textContent='行程文字已复制。';
    }catch{
      if(!active || attempt!==revision)return;
      preview.focus();
      preview.select();
      status.textContent='无法直接复制，已选中文本，可手动复制。';
    }
  };
  scope.value=date?'day':'all';
  render();
  scope.addEventListener('change',render);
  copy.addEventListener('click',copyText);
  return ()=>{active=false;scope.removeEventListener('change',render);copy.removeEventListener('click',copyText);};
}
