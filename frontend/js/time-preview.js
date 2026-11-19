const identity=context=>context?JSON.stringify([context.accountId,context.tripId,context.version,context.loadEpoch]):null;

export function previewTime(date,time){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('请选择有效的日期和时间');
  const day=new Date(`${date}T00:00:00Z`);
  if(!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==date)throw new Error('日期无效');
  return `${date}T${time}:00+08:00`;
}

export function createTimePreview({getContext,request,onChange}={}){
  let sequence=0,active=null;
  const reset=()=>{++sequence;active?.abort();active=null;onChange?.({status:'IDLE'});};
  return {reset,
    async run(at){
      const context=getContext();if(!context)return false;
      active?.abort();const controller=new AbortController(),token=++sequence;
      active=controller;const key=identity(context);
      const current=()=>token===sequence && !controller.signal.aborted && key===identity(getContext());
      const publish=value=>onChange?.({at,...value});
      publish({status:'LOADING'});
      const timer=setTimeout(()=>controller.abort(),55000);
      let dashboard=null;
      const options={method:'POST',body:{expectedVersion:context.version,at},signal:controller.signal};
      try{
        const path=`/trips/${encodeURIComponent(context.tripId)}/time-preview`;
        dashboard=await request(path,options);
        if(!current())return false;
        publish({status:'AVAILABLE',dashboard,weatherPending:true});
        const conditions=await request(path+'/weather',options);
        if(!current())return false;
        dashboard={...dashboard,conditions};
        publish({status:'AVAILABLE',dashboard,weatherPending:false});return true;
      }catch(error){
        if(token!==sequence || key!==identity(getContext()))return false;
        if(dashboard){
          dashboard={...dashboard,conditions:{weather:{status:'UNAVAILABLE',sourceType:'UNKNOWN',notice:'未查找到天气'},crowd:{},warnings:[]}};
          publish({status:'AVAILABLE',dashboard,weatherPending:false,weatherError:true});
        }else publish({status:'ERROR',message:error.name==='AbortError'?'模拟查询超时，请重新选择时间。':error.message || '无法加载模拟行程'});
        return false;
      }finally{clearTimeout(timer);if(active===controller)active=null;}
    },
  };
}
