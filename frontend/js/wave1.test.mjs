import test from 'node:test';
import assert from 'node:assert/strict';
import {dayStripHTML, amapExternalNavURL, timelineCardsHTML} from './render.js';
import {tripExportICS, mountTripExport} from './trip-export.js';
import {normalizePoiItems, poiSuggestListHTML} from './poi-search.js';

test('dayStripHTML renders Day 1..N pills with is-active on the selected date', () => {
  const html = dayStripHTML([
    {date: '2026-12-06'},
    {date: '2026-12-07'},
    {date: '2026-12-08'},
  ], '2026-12-07');
  assert.match(html, /class="day-pill" data-action="switch-day" data-date="2026-12-06">Day 1 · 12-06</);
  assert.match(html, /class="day-pill is-active" data-action="switch-day" data-date="2026-12-07" aria-current="date">Day 2 · 12-07</);
  assert.match(html, /class="day-pill" data-action="switch-day" data-date="2026-12-08">Day 3 · 12-08</);
});

test('amapExternalNavURL uses marker link for valid coords and search fallback otherwise', () => {
  const withCoords = amapExternalNavURL({
    title: '雷峰塔',
    sourceType: 'USER',
    place: {name: '雷峰塔景区', lon: 120.1489, lat: 30.2312},
  }, '杭州');
  assert.equal(withCoords, 'https://uri.amap.com/marker?position=120.1489,30.2312&name=%E9%9B%B7%E5%B3%B0%E5%A1%94%E6%99%AF%E5%8C%BA');

  const noCoords = amapExternalNavURL({
    title: '灵隐寺',
    sourceType: 'USER',
    place: {name: '灵隐寺'},
  }, '杭州');
  assert.equal(noCoords, 'https://uri.amap.com/search?keyword=%E6%9D%AD%E5%B7%9E%20%E7%81%B5%E9%9A%90%E5%AF%BA');

  const mockWithCoords = amapExternalNavURL({
    title: '西湖',
    sourceType: 'MOCK',
    place: {name: '西湖', lon: 120.15, lat: 30.25},
  }, '杭州');
  assert.match(mockWithCoords, /^https:\/\/uri\.amap\.com\/search\?keyword=/);

  const cardHTML = timelineCardsHTML([{id: 's1', title: '雷峰塔', status: 'PLANNED', sourceType: 'USER', place: {name: '雷峰塔', lon: 120.1489, lat: 30.2312}}], [], {city: '杭州'});
  assert.match(cardHTML, /class="place-nav-ext-link" href="https:\/\/uri\.amap\.com\/marker\?position=120\.1489,30\.2312/);
  assert.match(cardHTML, /高德导航/);
});

test('tripExportICS generates valid RFC 5545 calendar with Asia/Shanghai times', () => {
  const trip = {
    title: '杭州两日游',
    city: '杭州',
    days: [
      {
        date: '2026-12-06',
        stops: [
          {
            id: 'stop-1',
            title: '雷峰塔, 西湖',
            status: 'PLANNED',
            timeLocked: true,
            plannedStartAt: '2026-12-06T01:00:00Z',
            plannedEndAt: '2026-12-06T02:30:00Z',
            place: {name: '雷峰塔', address: '南山路15号'},
            notes: '带相机\n看夕阳',
          },
        ],
      },
      {
        date: '2026-12-07',
        stops: [
          {
            id: 'stop-2',
            title: '灵隐寺',
            status: 'PLANNED',
            plannedStartAt: '2026-12-07T02:00:00Z',
            durationMinutes: 90,
          },
        ],
      },
    ],
  };

  const dayICS = tripExportICS(trip, '2026-12-06', {now: new Date('2026-12-05T00:00:00Z')});
  assert.match(dayICS, /^BEGIN:VCALENDAR\r\n/);
  assert.match(dayICS, /DTSTART;TZID=Asia\/Shanghai:20261206T090000\r\n/);
  assert.match(dayICS, /DTEND;TZID=Asia\/Shanghai:20261206T103000\r\n/);
  assert.match(dayICS, /SUMMARY:雷峰塔\\, 西湖\r\n/);
  assert.match(dayICS, /LOCATION:雷峰塔 南山路15号\r\n/);
  assert.match(dayICS, /DESCRIPTION:状态：计划中\\n时间锁定\\n带相机\\n看夕阳\r\n/);
  assert.doesNotMatch(dayICS, /灵隐寺/);
  assert.match(dayICS, /END:VCALENDAR\r\n$/);

  const fullICS = tripExportICS(trip, null);
  assert.match(fullICS, /SUMMARY:灵隐寺\r\n/);
  assert.match(fullICS, /DTSTART;TZID=Asia\/Shanghai:20261207T100000\r\n/);
  assert.match(fullICS, /DTEND;TZID=Asia\/Shanghai:20261207T113000\r\n/);
});

test('mountTripExport triggers .ics download for selected scope', () => {
  const trip = {
    title: '周末游',
    city: '杭州',
    days: [{date: '2026-12-06', stops: [{id: 's1', title: '西湖', plannedStartAt: '2026-12-06T01:00:00Z', status: 'PLANNED'}]}],
  };
  const fields = {};
  for (const key of ['scope', 'preview', 'copy', 'ics', 'status']) {
    const handlers = {};
    fields[key] = {
      value: '',
      textContent: '',
      addEventListener: (type, fn) => { handlers[type] = fn; },
      removeEventListener: type => { delete handlers[type]; },
      fire: type => handlers[type]?.(),
    };
  }
  let downloaded = null;
  const dispose = mountTripExport(
    {querySelector: sel => fields[sel.slice(13, -1)]},
    trip,
    '2026-12-06',
    {download: (filename, content) => { downloaded = {filename, content}; }},
  );
  fields.ics.fire('click');
  assert.ok(downloaded);
  assert.equal(downloaded.filename, '周末游-2026-12-06.ics');
  assert.match(downloaded.content, /BEGIN:VCALENDAR/);
  assert.match(fields.status.textContent, /\.ics/);
  dispose();
});

test('normalizePoiItems and poiSuggestListHTML format AMap POI results safely', () => {
  const items = normalizePoiItems({
    poiList: {
      pois: [
        {name: '雷峰塔', adname: '西湖区', address: '南山路15号', location: {getLng: () => 120.1489, getLat: () => 30.2312}},
        {name: '<script>x</script>', address: '测试地址', location: {lng: 120.1, lat: 30.2}},
      ],
    },
  });
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {name: '雷峰塔', address: '西湖区 南山路15号', lat: 30.2312, lon: 120.1489});
  const html = poiSuggestListHTML(items);
  assert.match(html, /class="poi-suggest-item"/);
  assert.match(html, /class="poi-suggest-name">雷峰塔</);
  assert.match(html, /class="poi-suggest-addr">西湖区 南山路15号</);
  assert.doesNotMatch(html, /<script>/);
});

test('remaining itinerary action appears only for multi-day trips with an empty day', () => {
  const planned = {date:'2027-01-01', stops:[{id:'one'}]};
  const empty = {date:'2027-01-02', stops:[]};
  const render = days => dayStripHTML(days, planned.date, {showGenerateAll:true});
  assert.match(render([planned,empty]), /data-action="ai-generate-all"[^>]*>一键规划剩余行程</);
  assert.doesNotMatch(render([empty]), /ai-generate-all/);
  assert.doesNotMatch(render([planned,{...planned,date:empty.date}]), /ai-generate-all/);
});
