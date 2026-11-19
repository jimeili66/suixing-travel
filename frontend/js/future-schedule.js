import {previewTime} from './time-preview.js?v=time-preview-20261116';
const dateFormatter=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const beijingTime=at=>dateFormatter.format(new Date(at));
export function shiftDate(date,days){
  const value=new Date(`${date}T00:00:00Z`);value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().slice(0,10);
}
export function futureTimeStatus(date,time,now=Date.now()){
  try{
    const at=previewTime(date,time),future=Date.parse(at)>now;
    return {future,at,currentLabel:beijingTime(now),selectedLabel:`${date} ${time}`,
      message:future?'已确认：所选出发时间晚于当前北京时间。':'所选时间已经过去，请选择晚于当前北京时间的时刻。'};
  }catch{return {future:false,currentLabel:beijingTime(now),message:'请选择有效的出发日期和时间。'};}
}
export function futureDefaults(trip,now=Date.now()){
  const first=trip.days[0],start=beijingTime(first.startAt),end=beijingTime(first.endAt),today=beijingTime(now).slice(0,10);
  const time=start.slice(11,16),endTime=end.slice(11,16);
  let date=start.slice(0,10)>today?start.slice(0,10):today;
  if(!futureTimeStatus(date,time,now).future)date=shiftDate(today,1);
  return {date,time,endTime,today};
}
