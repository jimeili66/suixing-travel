import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addPackingItem} from './packing-items.js';

test('add a fifth task and keep previous progress across reloads',()=>{
  const data={categories:[{name:'行前准备',items:['证件','充电器','衣物','住宿'].map((label,i)=>({label,done:i===0}))}]};
  assert.deepEqual(addPackingItem(data,' 雨伞 ').item,{label:'雨伞',done:false});
  const restored=JSON.parse(JSON.stringify(data));
  assert.equal(restored.categories[0].items[0].done,true);
  addPackingItem(restored,'相机');
  assert.equal(restored.categories.length,2);
  assert.deepEqual(restored.categories[1].items.map(i=>i.label),['雨伞','相机']);
});
test('reject blanks and duplicates across categories without changing the list',()=>{
  const data={categories:[]};
  assert.ok(addPackingItem(data,'  ').error);
  assert.equal(data.categories.length,0);
  addPackingItem(data,'护照');
  assert.ok(addPackingItem(data,' 护照 ').error);
  assert.equal(data.categories[0].items.length,1);
});
