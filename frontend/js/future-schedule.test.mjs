import {test} from 'node:test';
import assert from 'node:assert/strict';
import {futureTimeStatus,futureDefaults,shiftDate} from './future-schedule.js';
const now=Date.parse('2026-11-17T23:14:30+08:00');
test('future status compares full Beijing date and time, including current-minute expiry',()=>{
  assert.equal(futureTimeStatus('2026-11-18','09:00',now).future,true);
  assert.equal(futureTimeStatus('2026-11-17','23:15',now).future,true);
  assert.equal(futureTimeStatus('2026-11-17','23:14',now).future,false);
  assert.equal(futureTimeStatus('2026-11-16','23:59',now).future,false);
  assert.equal(futureTimeStatus('2030-02-30','09:00',now).future,false);
  assert.equal(futureTimeStatus('2030-01-01','09:00',now).at,'2030-01-01T09:00:00+08:00');
});
test('defaults choose a future date and retain the prior daily time window',()=>{
  const data=futureDefaults({days:[{startAt:'2026-11-15T01:00:00Z',endAt:'2026-11-15T13:30:00Z'}]},now);
  assert.equal(data.date,'2026-11-18');assert.equal(data.time,'09:00');assert.equal(data.endTime,'21:30');
  assert.equal(futureTimeStatus(data.date,data.time,now).future,true);
});
test('date range is independent of the host timezone and supports leap years and year rollover',()=>{
  assert.equal(shiftDate('2028-02-28',2),'2028-03-01');
  assert.equal(shiftDate('2026-12-31',1),'2027-01-01');
});
