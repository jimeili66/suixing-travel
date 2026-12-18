import test from 'node:test';
import assert from 'node:assert/strict';
import {totals,outstanding} from './organizer.js';

test('住宿按晚汇总，已付与总开支分开统计',()=>{
  assert.deepEqual(totals({budget:50000,expenses:[{cents:1050,paid:true}],stays:[
    {arrival:'2026-12-31',departure:'2027-01-03',cents:20000,paid:false}
  ]}),{total:61050,paid:1050,left:-11050});
});
test('提醒按北京时间触发，忽略已预约项目',()=>{
  const reminders=['08:30','09:00','09:01'].map(t=>({remind:'2027-01-01T'+t+':00',done:t==='08:30'}));
  assert.deepEqual(outstanding({bookings:reminders},'2027-01-01T09:00'),[reminders[1]]);
});
