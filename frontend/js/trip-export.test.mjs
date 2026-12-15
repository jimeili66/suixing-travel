import test from 'node:test';
import assert from 'node:assert/strict';
import {tripExportText,mountTripExport} from './trip-export.js';

const trip={title:'周末出游',city:'杭州',timezone:'Asia/Shanghai',dataMode:'DEMO',displayLabel:'示例行程',days:[
  {date:'2026-12-06',stops:[{title:'第一天景点',plannedStartAt:'2026-12-06T01:00:00Z',status:'PLANNED',timeLocked:true}]},
  {date:'2026-12-07',stops:[{title:'第二天景点',plannedStartAt:'2026-12-07T03:15:00Z',status:'PLANNED'}]},
  {date:'2026-12-08',stops:[]}
]};
test('single-day export preserves local time and excludes other days',()=>{
  const text=tripExportText(trip,'2026-12-06');
  assert.match(text,/09:00 第一天景点 .*时间锁定/);
  assert.match(text,/虚构演示数据/);
  assert.doesNotMatch(text,/2026-12-07|第二天景点/);
});
test('full export retains all dates and empty day has an explanation',()=>{
  assert.match(tripExportText(trip),/第一天景点[\s\S]*11:15 第二天景点/);
  assert.match(tripExportText(trip,'2026-12-08'),/当天暂无行程安排/);
  assert.doesNotMatch(tripExportText(trip,'2026-12-09'),/第一天景点|第二天景点/);
});
function mount(clipboard){
  const fields={};
  for(const key of ['scope','preview','copy','status']){
    const handlers={};
    fields[key]={ value:'', addEventListener:(type,fn)=>handlers[type]=fn,removeEventListener:type=>delete handlers[type],
      fire:type=>handlers[type]?.(), focus(){this.focused=true;},select(){this.selected=true;} };
  }
  const dispose=mountTripExport({querySelector:selector=>fields[selector.slice(13,-1)]},trip,'2026-12-07',{clipboard});
  return {...fields,dispose};
}
test('dialog defaults to the chosen date, then copies the displayed full trip on request', async()=>{
  let copied;
  const {scope,preview,copy,status}=mount({writeText:async text=>{copied=text;}});
  assert.equal(scope.value,'day');
  assert.doesNotMatch(preview.value,/第一天景点/);
  scope.value='all';
  scope.fire('change');
  await copy.fire('click');
  assert.match(copied,/第一天景点[\s\S]*第二天景点/);
  assert.equal(copied,preview.value);
  assert.match(status.textContent,/已复制/);
});
test('clipboard denied selects the current preview for manual copying',async()=>{
  const {copy,preview,status,dispose}=mount({writeText:async()=>{throw Error('denied');}});
  await copy.fire('click');
  assert.equal(preview.focused,true);
  assert.equal(preview.selected,true);
  assert.match(status.textContent,/手动复制/);
  dispose();
  assert.equal(copy.fire('click'),undefined);
});
test('export includes stop start-end time ranges, daily span, overall date range, and Chinese status labels',()=>{
  const richTrip={title:'杭州五日游',city:'杭州',timezone:'Asia/Shanghai',dataMode:'LIVE',displayLabel:'v2',days:[
    {date:'2026-12-11',stops:[
      {title:'断桥残雪',plannedStartAt:'2026-12-11T01:00:00Z',plannedEndAt:'2026-12-11T01:45:00Z',status:'PLANNED'},
      {title:'白堤',plannedStartAt:'2026-12-11T02:15:00Z',durationMinutes:60,status:'IN_PROGRESS'},
    ]},
    {date:'2026-12-12',stops:[
      {title:'灵隐寺',plannedStartAt:'2026-12-12T01:30:00Z',forecastEndAt:'2026-12-12T03:30:00Z',status:'COMPLETED'},
    ]},
  ]};
  const single=tripExportText(richTrip,'2026-12-11');
  assert.match(single,/时间范围：2026-12-11 · 09:00–11:15（共 2 站）/);
  assert.match(single,/2026-12-11（09:00–11:15）/);
  assert.match(single,/09:00–09:45 断桥残雪 \[计划中\]/);
  assert.match(single,/10:15–11:15 白堤 \[进行中\]/);
  assert.doesNotMatch(single,/\[PLANNED\]/);

  const full=tripExportText(richTrip);
  assert.match(full,/日期范围：2026-12-11 至 2026-12-12（共 2 天）/);
  assert.match(full,/09:30–11:30 灵隐寺 \[已完成\]/);
});
