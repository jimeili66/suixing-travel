const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.date,context.version,context.loadEpoch,context.scope]):null;
export function needsTravelTimes(stops,legs,now=Date.now()){
  const active=stops.filter(stop=>stop.status!=='SKIPPED');
  return active.slice(0,-1).some((stop,index)=>{
    const leg=legs.find(leg=>leg.fromStopId===stop.id && leg.toStopId===active[index+1].id);
    if(!leg || !Number.isInteger(leg.durationMinutes) || leg.durationMinutes<0)return true;
    if(leg.sourceType==='USER')return false;
    const age=now-Date.parse(leg.fetchedAt);
    return leg.sourceType!=='PROVIDER' || !Number.isFinite(age) || age<0 || age>=6*3600000;
  });
}
export function createTravelTimes({getContext,request,onResult,onState}={}){
  let active=null,sequence=0,lastKey=null,lastResult=null;
  return {
    invalidate(){++sequence;active?.controller.abort();active=null;lastKey=null;lastResult=null;},
    async run({force=false}={}){
      if(active)return false;
      const context=getContext();if(!context)return false;
      const snapshot={...context},key=identity(snapshot),controller=new AbortController(),token=++sequence;
      if(!force && lastKey===key){onResult?.(lastResult,snapshot);return true;}
      active={token,controller};onState?.({pending:true});
      const current=()=>token===sequence && !controller.signal.aborted && key===identity(getContext());
      try{
        const response=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/travel-times`,{
          method:'POST',body:{expectedVersion:snapshot.version},signal:controller.signal});
        if(!current())return false;
        if(response?.tripId!==snapshot.tripId || response.date!==snapshot.date || response.baseVersion!==snapshot.version || !Array.isArray(response.legs))throw new Error('交通结果与当前行程不匹配。');
        lastKey=key;lastResult=response;onResult?.(response,snapshot);onState?.({pending:false});return true;
      }catch(error){
        if(current() && error.name!=='AbortError')onState?.({pending:false,error:true,message:error.message || '交通查询未完成，请点击查询交通重试。'});
        return false;
      }finally{if(active?.token===token)active=null;}
    },
  };
}
