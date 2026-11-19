const identity=context=>context?JSON.stringify([context.tripId,context.date,context.version,context.loadEpoch]):null;
export function createWeatherSearch({getContext,request,onResult,onState}={}) {
  let active=null,sequence=0;
  return {
    isPending(){return !!active;},
    invalidate(){++sequence;active?.controller.abort();active=null;},
    async run(){
      if(active)return false;
      const context=getContext();if(!context)return false;
      const snapshot={...context},key=identity(snapshot),controller=new AbortController(),token=++sequence;
      active={token,controller};onState?.({pending:true,message:'正在联网查询实际今天天气，请稍候…'});
      const current=()=>token===sequence && !controller.signal.aborted && key===identity(getContext());
      try{
        const response=await request(`/trips/${encodeURIComponent(snapshot.tripId)}/days/${encodeURIComponent(snapshot.date)}/weather-search`,{method:'POST',body:{expectedVersion:snapshot.version},signal:controller.signal});
        if(!current())return false;
        onResult?.(response.conditions || response,snapshot);onState?.({pending:false,message:'天气查询已更新；没有自动生成或重新生成攻略。'});return true;
      }catch(error){
        if(current() && error.name!=='AbortError'){onResult?.({weather:null,crowd:{value:null,sourceType:'UNKNOWN'},warnings:[]},snapshot);onState?.({pending:false,error:true,message:`天气查询失败：${error.message || '请稍后重试。'} 可点击“查询实时天气”重试。`});}return false;
      }finally{if(active?.token===token)active=null;}
    },
  };
}
