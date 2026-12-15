import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildStopChanges,planningPreferenceChanges,acknowledgedPlanWarnings,summarizeCandidateWarnings,planningFormNotes} from './planning-inputs.js';
const form=values=>{const data=new FormData();for(const [key,value] of Object.entries(values))for(const item of Array.isArray(value)?value:[value])data.append(key,item);return data;};
const fields={title:'茶园散步',kind:'ATTRACTION',start:'2026-11-15T09:00',end:'2026-11-15T10:30',minDurationMinutes:'20',placeName:'茶园',address:'步道入口',lat:'',lon:'',coordSystem:'GCJ02',indoor:'false',deadline:'',notes:'和朋友约在付款柜台旁见面'};
const options={date:'2026-11-15',arrivalBufferMinutes:15};
test('editing planning fields never resets existing payment, estimated cost or ticket values',()=>{
  const original={title:'旧行程',estimatedCostCents:8900,paidCents:5000,ticketState:'USER_CONFIRMED',actualCostCents:7600,arrivalBufferMinutes:12,place:{id:'existing',openingWindows:[{startAt:'2026-11-15T00:00:00Z',endAt:'2026-11-15T10:00:00Z'}]}};
  const changes=buildStopChanges(form(fields),{...options,stop:original});
  for(const key of ['estimatedCostCents','paidCents','ticketState','actualCostCents']){assert.equal(Object.hasOwn(changes,key),false,key);assert.equal({...original,...changes}[key],original[key]);}
  assert.equal(changes.notes,fields.notes);assert.equal(changes.durationMinutes,90);assert.equal(changes.arrivalBufferMinutes,12);assert.equal(changes.place.id,'existing');assert.deepEqual(changes.place.openingWindows,original.place.openingWindows);
});
test('new planning stop omits financial fields and retains time, location and lock controls',()=>{
  const changes=buildStopChanges(form({...fields,lat:'30.2',lon:'120.1',mustKeep:'on',timeLocked:'on',deadline:'2026-11-15T09:20'}),options);
  assert.equal(changes.title,fields.title);assert.equal(changes.plannedStartAt,'2026-11-15T01:00:00.000Z');assert.equal(changes.plannedEndAt,'2026-11-15T02:30:00.000Z');assert.equal(changes.arrivalDeadline,'2026-11-15T01:20:00.000Z');assert.equal(changes.mustKeep,true);assert.equal(changes.timeLocked,true);assert.equal(changes.place.lat,30.2);assert.equal(changes.place.lon,120.1);assert.equal(changes.place.indoor,false);assert.equal(changes.arrivalBufferMinutes,15);
  for(const key of ['estimatedCostCents','paidCents','ticketState'])assert.equal(Object.hasOwn(changes,key),false);
});
test('removed financial form values cannot be submitted through the planning payload builder',()=>{
  const changes=buildStopChanges(form({...fields,cost:'90',paid:'50',ticketState:'NOT_REQUIRED'}),options);
  for(const key of ['estimatedCostCents','paidCents','ticketState'])assert.equal(Object.hasOwn(changes,key),false);
});
test('planning validation still rejects reversed times, another date and one missing coordinate',()=>{
  assert.throws(()=>buildStopChanges(form({...fields,end:'2026-11-15T08:00'}),options),/结束时间须晚于开始时间/);
  assert.throws(()=>buildStopChanges(form({...fields,start:'2026-11-14T09:00'}),options),/所选日期/);
  assert.throws(()=>buildStopChanges(form({...fields,lat:'30'}),options),/同时填写/);
});
test('planning preferences preserve existing trip and account budgets by omitting budgetCents',()=>{
  const changes=planningPreferenceChanges(form({maxWalkMeters:'9000',pace:'RELAXED',modes:['WALK','TRANSIT'],restMinutes:'20',arrivalBufferMinutes:'15',budget:'0'}));
  assert.deepEqual(changes,{maxWalkMeters:9000,pace:'RELAXED',travelModes:['WALK','TRANSIT'],restMinutes:20,arrivalBufferMinutes:15});
  assert.equal({...{budgetCents:100000},...changes}.budgetCents,100000);assert.equal({...{budgetCents:null},...changes}.budgetCents,null);
  assert.throws(()=>planningPreferenceChanges(form({maxWalkMeters:'9000',pace:'NORMAL',restMinutes:'15',arrivalBufferMinutes:'10'})),/至少选择一种交通/);
});
test('hidden required warning codes need explicit plan consent and never replace route acknowledgement',()=>{
  const original=[{code:'UNKNOWN_ROUTE',message:'路线待核实'},{code:'UNKNOWN_COST',message:'隐藏费用提示'},{code:'MOCK_DATA',message:'隐藏示例提示'}],visible=[original[0]],snapshot=structuredClone(original);
  assert.deepEqual(acknowledgedPlanWarnings(original,visible,[],false),[]);
  assert.deepEqual(acknowledgedPlanWarnings(original,visible,['UNKNOWN_ROUTE'],false),['UNKNOWN_ROUTE']);
  assert.deepEqual(acknowledgedPlanWarnings(original,visible,[],true),['UNKNOWN_COST','MOCK_DATA']);
  assert.deepEqual(acknowledgedPlanWarnings(original,visible,['UNKNOWN_ROUTE'],true),['UNKNOWN_ROUTE','UNKNOWN_COST','MOCK_DATA']);
  assert.deepEqual(original,snapshot);
});
test('only the exact seeded disclaimer is hidden in the editor and retained on unrelated edits',()=>{
  const seeded='MOCK 演示记录；付款、票务及营业时间均未经真实核验。',stop={notes:seeded};
  assert.equal(planningFormNotes(stop),'');
  assert.equal(buildStopChanges(form({...fields,notes:''}),{...options,stop}).notes,seeded);
  assert.equal(buildStopChanges(form({...fields,notes:'新约定：从南门进'}),{...options,stop}).notes,'新约定：从南门进');
  assert.equal(planningFormNotes({notes:fields.notes}),fields.notes);
  assert.equal(buildStopChanges(form({...fields,notes:''}),{...options,stop:{notes:fields.notes}}).notes,'');
  assert.equal(planningFormNotes({notes:`我的备注：${seeded}`} ),`我的备注：${seeded}`);
});
test('candidate warnings collapse repetitive opening-hours and route entries into concise summary lines with expandable details',()=>{
  const many=[
    {code:'UNKNOWN_OPENING_HOURS',message:'A营业/场次时间待确认。'},
    {code:'UNKNOWN_ROUTE',message:'A至B的路线待核实。'},
    {code:'UNKNOWN_OPENING_HOURS',message:'B营业/场次时间待确认。'},
    {code:'UNKNOWN_ROUTE',message:'B至C的路线待核实。'},
    {code:'USER_REPORTED_RAIN',message:'降雨来自用户报告。'},
  ];
  const grouped=summarizeCandidateWarnings(many);
  assert.deepEqual(grouped.summary,['2 个站点的营业 / 开放时间待核实。','2 段站间路线与交通时长待核实。','降雨来自用户报告。']);
  assert.equal(grouped.details.length,5);

  const few=summarizeCandidateWarnings(many.slice(0,2));
  assert.deepEqual(few.summary,['A营业/场次时间待确认。','A至B的路线待核实。']);
  assert.deepEqual(few.details,[]);
});
