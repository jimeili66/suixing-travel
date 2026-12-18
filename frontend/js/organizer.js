import {api} from './api.js?v=5';
import {escapeHTML as esc} from './render.js?v=conditions-3';

const titles={expenses:'旅行预算',stays:'住宿管理',bookings:'预约提醒'};
const money=c=>'¥'+(c/100).toLocaleString('zh-CN',{maximumFractionDigits:2});
const nights=s=>(Date.parse(s.departure)-Date.parse(s.arrival))/86400000;
const beijing=()=>new Date(Date.now()+28800000).toISOString().slice(0,16);
const price=r=>r.cents*(r.arrival?nights(r):1);
export function totals(data){
  const rows=[...data.expenses,...data.stays];
  const sum=list=>list.reduce((n,r)=>n+price(r),0);
  const total=sum(rows);
  return {total,paid:sum(rows.filter(r=>r.paid)),left:data.budget-total};
}
export function outstanding(data,now=beijing()){
  return data.bookings.filter(b=>!b.done&&b.remind.slice(0,16)<=now).sort((a,b)=>a.remind.localeCompare(b.remind));
}
function calendar(b){
  const date=new Date(b.remind.slice(0,16)+':00+08:00');
  const stamp=d=>d.toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
  const title=b.title.replace(/[\r\n]/g,' ').replace(/[\\,;]/g,c=>'\\'+c);
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Suixing//Booking//ZH','BEGIN:VEVENT',
    'UID:'+crypto.randomUUID()+'@suixing','DTSTAMP:'+stamp(new Date()),'DTSTART:'+stamp(date),
    'DTEND:'+stamp(new Date(+date+900000)),'SUMMARY:预约 '+title+'（'+b.visit+' 到访）',
    'BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:预约提醒','TRIGGER:PT0M','END:VALARM','END:VEVENT','END:VCALENDAR',''];
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([lines.join('\r\n')],{type:'text/calendar;charset=utf-8'}));
  a.download='预约提醒-'+b.visit+'.ics';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
const button=(text,cmd,i='')=>`<button type="button" data-cmd="${cmd}" data-i="${i}">${text}</button>`;
const input=(label,name,value='',attrs='')=>`<label>${label}<input name="${name}" value="${esc(String(value))}" ${attrs}></label>`;
const cost='type="number" min="0" step="0.01" max="9999999.99" required';
const cents=v=>Math.round(Number(v)*100);
function editor(kind,r,trip,day){
  const booking=kind==='bookings',stay=kind==='stays';
  const options=trip.days.flatMap(d=>d.stops.map(s=>`<option value="${esc(s.title)}">${d.date}</option>`)).join('');
  const name=input(stay?'酒店名称':booking?'预约项目或景点':'费用名称','title',r.title||'','required maxlength="80"'+(booking?' list="tripPlaces"':''));
  if(booking)return name+`<datalist id="tripPlaces">${options}</datalist>`+
    input('到访日期','visit',r.visit||day,'type="date" required')+
    input('提醒时间（北京时间）','remind',r.remind?.slice(0,16)||'','type="datetime-local" required');
  const next=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
  return name+(stay?input('酒店地址（选填）','address',r.address||'','maxlength="180"')+
    input('入住','arrival',r.arrival||day,'type="date" required')+
    input('退房','departure',r.departure||next,'type="date" required'):
    '<label>分类<select name="category">'+['交通','餐饮','门票','购物','其他'].map(c=>`<option ${r.category===c?'selected':''}>${c}</option>`).join('')+'</select></label>')+
    input(stay?'每晚房费（元，自动计入预算）':'金额（元）','amount',r.cents==null?'':r.cents/100,cost)+
    `<label class="check"><input type="checkbox" name="paid" ${r.paid?'checked':''}>已支付</label>`;
}
export function mountOrganizer({state,dialog,closeDialog,formSubmit,pending,notify}){
  const bar=document.querySelector('#tripOrganizer');
  let data,key,seq=0,lastAlert='';
  const current=()=>state.trip&&state.user?state.user.id+'/'+state.trip.id:null;
  const endpoint=()=>'/trips/'+encodeURIComponent(state.trip.id)+'/organizer';
  function draw(){
    bar.hidden=!current()||key!==current();
    if(bar.hidden)return;
    if(!data){bar.innerHTML=button('重新加载预算、住宿和预约','retry');return;}
    const {total,left}=totals(data),due=outstanding(data);
    const stay=data.stays.find(s=>s.arrival<=state.date&&s.departure>state.date);
    const next=data.bookings.filter(b=>!b.done).sort((a,b)=>a.remind.localeCompare(b.remind))[0];
    const tile=(k,t,alert=false)=>`<button type="button" data-cmd="${k}" class="${alert?'urgent':''}"><b>${titles[k]}</b><span>${esc(t)}</span><i>›</i></button>`;
    bar.classList.toggle('has-due',!!due.length);
    bar.innerHTML=tile('expenses',data.budget?(left<0?'超出 ':'剩余 ')+money(Math.abs(left)):total?'已安排 '+money(total):'设置总预算',!!data.budget&&left<0)+
      tile('stays',stay?.title||(data.stays.length?data.stays.length+' 段住宿':'添加酒店'))+
      tile('bookings',due.length?due.length+' 项到时 · '+due[0].title:next?next.remind.slice(5,16).replace('T',' ')+' '+next.title:'添加预约',!!due.length);
    const alert=key+JSON.stringify(due);
    if(due.length&&alert!==lastAlert)notify(state.trip.city+' · 该预约了：'+due[0].title);
    lastAlert=alert;
  }
  async function load(){
    const id=++seq;key=current();data=null;bar.hidden=true;
    if(!key)return;
    try{const result=await api(endpoint());if(id===seq)data=result;}
    catch{if(id!==seq)return;}
    if(id===seq)draw();
  }
  setInterval(drawIfChanged,30000);
  function drawIfChanged(){
    if(data&&current()===key&&lastAlert!==key+JSON.stringify(outstanding(data)))draw();
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)drawIfChanged();});
  bar.onclick=ev=>{
    const k=ev.target.closest('button')?.dataset.cmd;
    if(k==='retry')return load();
    if(titles[k]&&key===current()&&data)open(k);
  };
  function open(k,index=null){
    const trip=state.trip,base=data,rows=base[k],booking=k==='bookings',stay=k==='stays',budget=k==='expenses';
    const edit=['OWNER','EDITOR'].includes(trip.role)&&trip.status!=='ARCHIVED';
    const day=state.date||trip.startDate;
    const {total,left,paid}=totals(base);
    const heading=budget?`<div class="org-stats"><b>预算 ${base.budget?money(base.budget):'未设置'}</b><span>合计 ${money(total)} · 已付 ${money(paid)}</span><strong>${base.budget?(left<0?'超出 ':'剩余 ')+money(Math.abs(left)):''}</strong></div>`:'';
    const note=booking?'按北京时间在当前行程打开时提醒。关闭网页后请使用日历提醒，预约需自行办理。':stay?'住宿费按入住晚数自动计入旅行预算。':'预算含住宿费和待付费用，房费请在住宿管理中填写。';
    const list=rows.map((r,i)=>{
      const due=booking&&!r.done&&r.remind.slice(0,16)<=beijing();
      const detail=booking?r.visit+' 到访 · '+r.remind.slice(0,16).replace('T',' ')+' 提醒 · '+(r.done?'已预约':due?'已到提醒时间':'待预约'):
        (stay?r.arrival+' 至 '+r.departure+' · '+nights(r)+' 晚 · '+money(r.cents)+'/晚 '+r.address:r.category)+' · '+money(price(r))+(r.paid?' 已付':' 待付');
      const map=stay?`<a target="_blank" rel="noopener noreferrer" href="https://uri.amap.com/search?keyword=${encodeURIComponent(r.title+' '+r.address)}&city=${encodeURIComponent(trip.city)}">地图查看</a>`:'';
      return `<article class="${due?'urgent':''}"><b>${esc(r.title)}</b><small>${esc(detail)}</small>${map}${booking?button('导出日历','calendar',i):''}${edit?button(booking?(r.done?'改为待预约':'标为已预约'):(r.paid?'改为待付':'标为已付'),'toggle',i)+button('编辑','edit',i)+button('删除','delete',i):''}</article>`;
    }).join('');
    const room=budget&&base.stays.length?button('住宿合计 '+money(base.stays.reduce((n,r)=>n+price(r),0))+' ›','stays'):'';
    const fields=index==='limit'?input('总预算（元，填 0 取消上限）','amount',base.budget/100,cost.replace('9999999.99','99999999.99')):editor(k,rows[index]||{},trip,day);
    const controls=edit?(budget?button('设置预算','limit'):'')+button(stay?'＋ 添加酒店':booking?'＋ 添加预约':'＋ 记一笔','new'):'只读';
    const html=index===null?heading+controls+room+(list||'<p>暂无记录</p>'):
      '<form>'+fields+'<div class="dialog-actions"><button class="primary-btn" type="submit">保存</button>'+button('返回','back')+'</div></form>';
    dialog(titles[k]+' · '+trip.city,`<div class="org-box"><p>${note}</p>${html}</div>`,el=>{
      const box=el.querySelector('.org-box');
      async function save(update){
        if(base!==data||current()!==key||state.tripLoading)throw new Error('行程已变化，请重新打开');
        const next=structuredClone(base);update(next);
        const result=await api(endpoint(),{method:'POST',body:next});
        if(current()!==key||state.trip?.id!==trip.id)return;
        ++seq;data=result;draw();
        if(el.open&&box.isConnected)open(k);
      }
      box.onclick=ev=>{
        const target=ev.target.closest('[data-cmd]');if(!target)return;
        const cmd=target.dataset.cmd,i=Number(target.dataset.i);
        if(base!==data||key!==current()){closeDialog();return;}
        if(cmd==='calendar')return calendar(rows[i]);
        if(cmd==='stays')return open('stays');
        if(cmd==='back')return open(k);
        if(cmd==='new'||cmd==='edit'||cmd==='limit')return open(k,cmd==='edit'?i:cmd);
        if(cmd==='delete'&&!confirm('删除「'+rows[i].title+'」？'))return;
        pending(box,()=>save(next=>{
          if(cmd==='delete')next[k].splice(i,1);
          else {const f=booking?'done':'paid';next[k][i][f]=!rows[i][f];}
        }));
      };
      if(index!==null)formSubmit(el,fd=>save(next=>{
        const v=Object.fromEntries(fd);
        if(index==='limit'){next.budget=cents(v.amount);return;}
        v.title=v.title.trim();if(!v.title)throw new Error('请填写名称');
        if(booking){
          if(v.remind.slice(0,10)>v.visit)throw new Error('提醒时间不能晚于到访日期');
          v.done=rows[index]?.done||false;
        }else{
          v.paid=fd.has('paid');v.cents=cents(v.amount);delete v.amount;
          if(stay&&!(nights(v)>=1&&nights(v)<=365))throw new Error('请检查入住与退房日期，最多 365 晚');
          if(!stay&&!v.cents)throw new Error('金额须大于 0');
        }
        if(index==='new')next[k].push(v);else next[k][index]=v;
      }));
    });
  }
  return load;
}

