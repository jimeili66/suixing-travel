import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmedPlan,createAssistantStore,
  shouldFallbackToAssistant,
  buildReplacementStopChanges,
  mapAssistantSimulation,
  assistantThreadHTML,
} from './assistant.js';

test('assistant store isolates threads per trip/date and caps history to 6 messages', () => {
  const store = createAssistantStore(6);
  for (let i = 1; i <= 8; i++) {
    store.append('trip-1', '2026-12-06', {role: i % 2 ? 'user' : 'assistant', content: `msg-${i}`});
  }
  store.append('trip-1', '2026-12-07', {role: 'user', content: 'other-day'});

  const day6 = store.get('trip-1', '2026-12-06');
  assert.equal(day6.length, 6);
  assert.equal(day6[0].content, 'msg-3');
  assert.equal(day6[5].content, 'msg-8');

  const reqHistory = store.historyForRequest('trip-1', '2026-12-06');
  assert.deepEqual(reqHistory[0], {role: 'user', content: 'msg-3'});

  assert.equal(store.get('trip-1', '2026-12-07').length, 1);
  store.clear('trip-1', '2026-12-06');
  assert.equal(store.get('trip-1', '2026-12-06').length, 0);
  assert.equal(store.get('trip-1', '2026-12-07').length, 1);
});

test('shouldFallbackToAssistant detects clarification and unrecognized change responses', () => {
  assert.equal(shouldFallbackToAssistant({status: 'READY'}), false);
  assert.equal(shouldFallbackToAssistant({status: 'NEEDS_INPUT'}), true);
  assert.equal(shouldFallbackToAssistant({clarificationNeeded: true}), true);
  assert.equal(shouldFallbackToAssistant(new Error('请一次说明一种调整')), true);
  assert.equal(shouldFallbackToAssistant(new Error('无法识别行程变更')), true);
  assert.equal(shouldFallbackToAssistant(new Error('网络连接中断')), false);
});

test('buildReplacementStopChanges maps AI category to valid StopInput fields and clears stale coords', () => {
  const original = {
    id: 'stop-1',
    title: '梁园',
    kind: 'ATTRACTION',
    place: {name: '梁园', lat: 23.03, lon: 113.11},
  };
  const changes = buildReplacementStopChanges(original, {
    title: '佛山市博物馆',
    placeName: '佛山市博物馆新馆',
    address: '顺德区乐从镇华康道',
    category: 'SIGHT',
    indoor: true,
    durationMinutes: 90,
    summary: '室内避雨好去处',
  });
  assert.equal(changes.sourceType, 'USER');
  assert.equal(changes.title, '佛山市博物馆');
  assert.equal(changes.kind, 'ATTRACTION');
  assert.equal(changes.place.name, '佛山市博物馆新馆');
  assert.equal(changes.place.address, '顺德区乐从镇华康道');
  assert.equal(changes.place.indoor, true);
  assert.equal(changes.place.lat, null);
  assert.equal(changes.place.lon, null);
  assert.equal(changes.notes, '室内避雨好去处');
});

test('mapAssistantSimulation maps PAUSE to REST and selects current or next stop', () => {
  const dashboard = {current: {id: 'cur-1'}, next: {id: 'next-2'}};
  assert.deepEqual(
    mapAssistantSimulation({eventType: 'PAUSE', minutes: 25}, dashboard),
    {scenario: 'REST', parameters: {minutes: 25, targetStopId: 'cur-1'}},
  );
  assert.deepEqual(
    mapAssistantSimulation({eventType: 'QUEUE', minutes: 45}, dashboard),
    {scenario: 'QUEUE', parameters: {minutes: 45, targetStopId: 'next-2'}},
  );
  assert.deepEqual(
    mapAssistantSimulation({eventType: 'RAIN'}, dashboard),
    {scenario: 'RAIN', parameters: {}},
  );
});

test('assistantThreadHTML renders escaped chat bubbles, clear button, and latest action button', () => {
  const html = assistantThreadHTML([
    {role: 'user', content: '<script>你好</script>'},
    {
      role: 'assistant',
      content: '建议换成佛山市博物馆',
      suggestedAction: {type: 'REPLACE_STOP', label: '一键替换为「佛山市博物馆」', targetStopId: 's1'},
    },
  ], {canMutate: true});
  assert.match(html, /class="assistant-clear-btn" data-action="assistant-clear">清空对话</);
  assert.match(html, /class="assistant-msg is-user"/);
  assert.match(html, /&lt;script&gt;你好&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /class="assistant-msg is-ai"/);
  assert.match(html, /class="assistant-action-btn" data-assistant-action-index="1">一键替换为「佛山市博物馆」</);

  const loadingHTML = assistantThreadHTML([], {loading: true});
  assert.match(loadingHTML, /AI 助手思考中…/);
  assert.equal(assistantThreadHTML([]), '');
});

test('only accept explicit confirmation of the latest route',()=>{
  const action={type:'PLAN_TRIP',label:'确认排入北京行程',token:'private-token'};
  const messages=[{role:'assistant',suggestedAction:action,content:'北京五日'}];
  assert.equal(confirmedPlan(messages,'确定排进去'),action);
  assert.equal(confirmedPlan(messages,'20号开始，帮我排进去'),null);
  assert.equal(confirmedPlan(messages,'确定排进去吗？'),null);
  assert.equal(confirmedPlan([...messages,{role:'user',content:'改下日期'}],'确认'),null);
  assert.match(assistantThreadHTML(messages),/确认排入北京行程/);
  assert.doesNotMatch(assistantThreadHTML(messages),/private-token/);
});
