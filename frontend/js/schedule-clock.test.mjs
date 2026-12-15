import {test} from 'node:test';
import assert from 'node:assert/strict';
let module;try{module=await import('./schedule-clock.js');}catch{}
function dashboard(){return {trip:{dataMode:'DEMO'},day:{date:'2026-11-13'},
  current:{id:'silk'},stops:[
    {id:'museum',order:0,title:'浙江省博物馆',status:'COMPLETED',plannedStartAt:'2026-11-13T09:30:00+08:00',plannedEndAt:'2026-11-13T11:30:00+08:00',actualEndAt:'2026-11-13T11:30:00+08:00'},
    {id:'meal',order:1,title:'午餐',status:'COMPLETED',plannedStartAt:'2026-11-13T12:00:00+08:00',plannedEndAt:'2026-11-13T13:15:00+08:00'},
    {id:'silk',order:2,title:'丝绸博物馆',status:'IN_PROGRESS',plannedStartAt:'2026-11-13T13:45:00+08:00',plannedEndAt:'2026-11-13T15:30:00+08:00',forecastEndAt:'2026-11-13T16:00:00+08:00'},
  ]};}

test('10:49 follows the museum time slot instead of the seeded afternoon progress',()=>{
  assert.equal(typeof module?.scheduleAt,'function');
  const original=dashboard(),before=structuredClone(original);
  const view=module.scheduleAt(original,Date.parse('2026-11-16T10:49:42+08:00'));
  assert.equal(view.current.id,'museum');assert.equal(view.current.remainingMinutes,41);
  assert.equal(view.next.id,'meal');assert.equal(view.stops[2].status,'PLANNED');
  assert.equal(view.clockReference.mode,'SELECTED_DAY');
  assert.equal(view.stops[0].recordedStatus,'COMPLETED');
  assert.deepEqual(original,before);
});

test('clock crossings update current, gap, next and finish without a model or server',()=>{
  assert.equal(typeof module?.scheduleAt,'function');
  const at=time=>module.scheduleAt(dashboard(),Date.parse(`2026-11-13T${time}+08:00`));
  assert.equal(at('09:29:59').clockReference.phase,'BEFORE_START');
  assert.equal(at('09:30:00').current.id,'museum');
  assert.equal(at('11:30:00').current,null);assert.equal(at('11:30:00').next.id,'meal');
  assert.equal(at('11:30:00').clockReference.phase,'BETWEEN_STOPS');
  assert.equal(at('12:00:00').current.id,'meal');
  assert.equal(at('15:59:59').current.id,'silk');
  assert.equal(at('16:00:00').clockReference.phase,'FINISHED');
});

test('empty days and skipped stops stay explicit, manual simulation never follows realtime',()=>{
  assert.equal(typeof module?.scheduleAt,'function');
  const data=dashboard();data.stops[0].status='SKIPPED';
  const view=module.scheduleAt(data,Date.parse('2026-11-13T10:49:00+08:00'));
  assert.equal(view.current,null);assert.equal(view.next.id,'meal');
  assert.equal(module.scheduleAt({...data,stops:[]},Date.now()).clockReference.phase,'EMPTY');
  const preview={...data,preview:{mode:'TIME_PREVIEW',at:'2026-11-13T15:00:00+08:00'}};
  assert.equal(module.scheduleAt(preview,Date.now()),preview);
});

test('real future trips remain upcoming instead of borrowing today clock hour',()=>{
  const data={...dashboard(),trip:{dataMode:'LIVE'}};
  const view=module.scheduleAt(data,Date.parse('2026-11-12T14:00:00+08:00'));
  assert.equal(view.current,null);assert.equal(view.next.id,'museum');
  assert.equal(view.clockReference.mode,'UPCOMING');assert.equal(view.clockReference.phase,'BEFORE_START');
  assert.ok(view.stops.every(stop=>stop.status==='PLANNED'));
  assert.equal(view.stops[0].recordedStatus,'COMPLETED');
});

test('real past dates stay finished when the clock passes midnight',()=>{
  const data={...dashboard(),trip:{dataMode:'LIVE'}};
  const view=module.scheduleAt(data,Date.parse('2026-11-14T00:01:00+08:00'));
  assert.equal(view.current,null);assert.equal(view.next,null);
  assert.equal(view.clockReference.mode,'PAST');assert.ok(view.stops.every(stop=>stop.status==='COMPLETED'));
});

test('an expired demo uses the real date for timeline and map status',()=>{
  const data=dashboard();data.day.endAt='2026-11-13T21:30:00+08:00';
  const view=module.scheduleAt(data,Date.parse('2026-12-07T14:15:00+08:00'));
  assert.equal(view.current,null);
  assert.equal(view.next,null);
  assert.equal(view.clockReference.phase,'FINISHED');
  const oldActive=view.stops.find(stop=>stop.id==='silk');
  assert.equal(oldActive.recordedStatus,'IN_PROGRESS');
  assert.equal(oldActive.status,'COMPLETED');
  assert.equal(module.scheduleStatus(oldActive),'时间待重设');
});
