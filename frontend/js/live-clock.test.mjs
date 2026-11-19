import {test} from 'node:test';
import assert from 'node:assert/strict';

let clock;
try{clock=await import('./live-clock.js');}catch{}

function fixture(){
  const root=new EventTarget(),view=new EventTarget();
  const header={textContent:''},hero={textContent:''};
  root.visibilityState='visible';root.defaultView=view;
  root.querySelectorAll=selector=>selector==='#clockTime'?[header]:selector==='.now-time'?[hero]:[header,hero];
  let now=Date.parse('2026-11-15T16:12:59Z'),id=0;
  const timers=new Map();
  const options={root,now:()=>now,setInterval:callback=>{timers.set(++id,callback);return id;},clearInterval:key=>timers.delete(key)};
  return {root,view,header,hero,timers,options,setNow:value=>{now=Date.parse(value);}};
}

test('clock displays current Shanghai time including seconds across midnight',()=>{
  assert.equal(typeof clock?.renderLiveClock,'function');
  const f=fixture();
  clock.renderLiveClock(f.root,Date.parse('2026-11-15T15:59:59Z'));
  assert.equal(f.hero.textContent,'23:59:59');
  clock.renderLiveClock(f.root,Date.parse('2026-11-15T16:00:00Z'));
  assert.equal(f.hero.textContent,'00:00:00');
  assert.equal(f.header.textContent,f.hero.textContent);
});

test('simulation fixes only the trip clock while header keeps real time, then restores immediately',()=>{
  assert.equal(typeof clock?.setClockPreview,'function');
  const f=fixture();
  clock.setClockPreview('2026-11-13T10:00:00+08:00');
  clock.renderLiveClock(f.root,Date.parse('2026-11-15T16:12:59Z'));
  assert.equal(f.hero.textContent,'10:00:00');assert.equal(f.header.textContent,'00:12:59');
  clock.setClockPreview(null);clock.renderLiveClock(f.root,Date.parse('2026-11-15T16:13:00Z'));
  assert.equal(f.hero.textContent,'00:13:00');
});

test('scheduled ticks use the current clock rather than accumulated timer intervals',()=>{
  assert.equal(typeof clock?.startLiveClock,'function');
  const f=fixture(),stop=clock.startLiveClock(f.options);
  assert.equal(f.hero.textContent,'00:12:59');assert.equal(f.timers.size,1);
  f.setNow('2026-11-15T16:14:02Z');
  [...f.timers.values()][0]();
  assert.equal(f.hero.textContent,'00:14:02');
  stop();assert.equal(f.timers.size,0);
});

test('returning to the tab or restoring a page immediately corrects the time without duplicate timers',()=>{
  assert.equal(typeof clock?.startLiveClock,'function');
  const f=fixture(),stop=clock.startLiveClock(f.options);
  f.root.visibilityState='hidden';f.root.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.timers.size,0);
  f.setNow('2026-11-15T17:20:30Z');
  f.root.visibilityState='visible';f.root.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.hero.textContent,'01:20:30');assert.equal(f.timers.size,1);
  f.view.dispatchEvent(new Event('pageshow'));assert.equal(f.timers.size,1);
  f.view.dispatchEvent(new Event('pagehide'));assert.equal(f.timers.size,0);
  f.setNow('2026-11-15T18:30:40Z');f.view.dispatchEvent(new Event('pageshow'));
  assert.equal(f.hero.textContent,'02:30:40');assert.equal(f.timers.size,1);
  stop();f.root.dispatchEvent(new Event('visibilitychange'));f.view.dispatchEvent(new Event('pageshow'));
  assert.equal(f.timers.size,0);
});
