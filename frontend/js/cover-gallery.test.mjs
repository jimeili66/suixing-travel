import {test} from 'node:test';
import assert from 'node:assert/strict';
import {coverGalleryEntries,coverWheelTarget} from './cover-gallery.js';

test('cover thumbnails keep today’s order and the attribution for the actual pictured stop',()=>{
  const stops=[{id:'meal',title:'公园前一带午餐',kind:'MEAL'},{id:'other',title:'午餐',kind:'MEAL'},{id:'site',title:'南越王博物院（王墓展区）',kind:'ATTRACTION'},{id:'again',title:'南越王博物院（王墓展区）',kind:'ATTRACTION'}];
  const entries=coverGalleryEntries({trip:{city:'广州'},stops});
  assert.deepEqual(entries.map(entry=>[entry.id,entry.number]),[['meal',1],['site',3]]);
  assert.equal(entries[0].photo.caption,'附近街景');
  assert.match(entries[1].photo.sourceUrl,/^https:\/\/commons\.wikimedia\.org\//);
  assert.deepEqual(coverGalleryEntries({trip:{city:'杭州'},stops}),[]);
  assert.deepEqual(coverGalleryEntries(null),[]);
});

test('vertical wheel scrolls the photo strip in both directions and releases the page at its edges',()=>{
  const strip={scrollLeft:125,scrollWidth:630,clientWidth:300};
  assert.equal(coverWheelTarget({deltaY:60},strip),185);
  assert.equal(coverWheelTarget({deltaY:-60},strip),65);
  assert.equal(coverWheelTarget({deltaY:1,deltaMode:1},strip),141);
  assert.equal(coverWheelTarget({deltaY:1,deltaMode:2},strip),330);
  assert.equal(coverWheelTarget({deltaY:-2},{...strip,scrollLeft:0}),null);
  assert.equal(coverWheelTarget({deltaY:2},{...strip,scrollLeft:330}),null);
  assert.equal(coverWheelTarget({deltaY:2},{...strip,scrollWidth:300,scrollLeft:0}),null);
  assert.equal(coverWheelTarget({deltaY:5,deltaX:25},strip),null);
  assert.equal(coverWheelTarget({deltaY:5,ctrlKey:true},strip),null);
});
