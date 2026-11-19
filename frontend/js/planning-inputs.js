const isoTime=value=>value?new Date(`${value}:00+08:00`).toISOString():null;
const seededNote='MOCK 演示记录；付款、票务及营业时间均未经真实核验。';
export const planningFormNotes=stop=>stop?.notes===seededNote?'':stop?.notes || '';

export function acknowledgedPlanWarnings(originalWarnings,visibleWarnings,checked,confirmPlan=false){
  const visibleCodes=new Set(visibleWarnings.map(warning=>warning.code));
  return [...new Set([...checked,...(confirmPlan?originalWarnings.filter(warning=>!visibleCodes.has(warning.code)).map(warning=>warning.code):[])])];
}

export function planningPreferenceChanges(data){
  const changes={maxWalkMeters:Number(data.get('maxWalkMeters')),pace:data.get('pace'),travelModes:data.getAll('modes'),restMinutes:Number(data.get('restMinutes')),arrivalBufferMinutes:Number(data.get('arrivalBufferMinutes'))};
  if(!changes.travelModes.length)throw new Error('请至少选择一种交通方式。');
  return changes;
}

export function buildStopChanges(data,{stop=null,date,arrivalBufferMinutes}={}){
  const startAt=isoTime(data.get('start')),endAt=isoTime(data.get('end'));
  const duration=Math.round((new Date(endAt)-new Date(startAt))/60000);
  if(duration<=0)throw new Error('结束时间须晚于开始时间。');
  if(data.get('start').slice(0,10)!==date || data.get('end').slice(0,10)!==date)throw new Error('节点起止时间须位于所选日期。');
  if(Boolean(data.get('lat'))!==Boolean(data.get('lon')))throw new Error('经度和纬度需要同时填写。');
  const place={...(stop?.place || {}),id:stop?.place?.id || null,name:data.get('placeName') || data.get('title'),address:data.get('address'),lat:data.get('lat')===''?null:Number(data.get('lat')),lon:data.get('lon')===''?null:Number(data.get('lon')),coordSystem:data.get('coordSystem'),indoor:data.get('indoor')===''?null:data.get('indoor')==='true',openingWindows:stop?.place?.openingWindows || null};
  const notes=stop?.notes===seededNote && data.get('notes')===''?stop.notes:data.get('notes');
  return {title:data.get('title'),kind:data.get('kind'),place,plannedStartAt:startAt,plannedEndAt:endAt,durationMinutes:duration,minDurationMinutes:Number(data.get('minDurationMinutes')),mustKeep:!!data.get('mustKeep'),timeLocked:!!data.get('timeLocked'),arrivalDeadline:isoTime(data.get('deadline')),arrivalBufferMinutes:stop?.arrivalBufferMinutes ?? arrivalBufferMinutes,notes,sourceType:'USER'};
}
