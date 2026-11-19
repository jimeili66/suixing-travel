import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scheduleWindow} from './schedule-window.js';

const day={date:'2026-11-13',startAt:'2026-11-13T01:00:00Z',endAt:'2026-11-13T13:00:00Z'};
test('past calendar days expire even when the same clock hour is inside the old plan',()=>{
  const state=scheduleWindow({day},Date.parse('2026-11-17T10:00:00+08:00'));
  assert.equal(state.expired,true);assert.equal(state.endLabel,'2026-11-13 21:00');
  assert.equal(state.currentLabel,'2026-11-17 10:00');assert.equal(state.mode,'LIVE');
});
test('the end boundary expires, earlier and future scheduled days do not',()=>{
  assert.equal(scheduleWindow({day},Date.parse('2026-11-13T20:59:59+08:00')).expired,false);
  assert.equal(scheduleWindow({day},Date.parse('2026-11-13T21:00:00+08:00')).expired,true);
  assert.equal(scheduleWindow({day},Date.parse('2026-11-12T23:30:00+08:00')).expired,false);
  assert.equal(scheduleWindow({day},Date.parse('2026-11-14T00:00:00+08:00')).expired,true);
});
test('explicit preview compares the selected time and can recover an expired trip',()=>{
  const data={day,preview:{mode:'TIME_PREVIEW',at:'2026-11-13T14:00:00+08:00'}};
  const state=scheduleWindow(data,Date.parse('2026-11-17T10:00:00+08:00'));
  assert.equal(state.expired,false);assert.equal(state.mode,'PREVIEW');
  assert.equal(scheduleWindow({...data,preview:{mode:'TIME_PREVIEW',at:'2026-11-13T22:00:00+08:00'}}).expired,true);
});
test('empty days still expire; missing or invalid state never triggers a false alert',()=>{
  assert.equal(scheduleWindow({day,stops:[]},Date.parse('2026-11-14T10:00:00+08:00')).expired,true);
  assert.equal(scheduleWindow(null).expired,false);
  assert.equal(scheduleWindow({day:{endAt:'invalid'}}).expired,false);
});
