import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {photoForPlace,placeSearchLinks,canFindPlacePhoto} from './place-media.js';

test('photo matches the city and the specific branch, with attribution',()=>{
  const stop={title:'南越王博物院（王墓展区）',place:{name:'南越王博物院'}};
  const photo=photoForPlace(stop,'广州市');
  assert.equal(photo.src,'/js/place-media/nanyue-tomb.jpg');
  assert.equal(new URL(photo.sourceUrl).hostname,'commons.wikimedia.org');
  assert.equal(new URL(photo.licenseUrl).hostname,'creativecommons.org');
  assert.equal(photoForPlace(stop,'杭州'),null);
  assert.equal(photoForPlace({...stop,title:'南越王博物院（王宫展区）',place:{name:'南越王墓博物馆'}},'广州'),null);
});

test('platform jumps encode user-supplied names as search text only',()=>{
  const title='王墓展区 /?q=a&url=https://other.example/#站';
  const {query,links}=placeSearchLinks({title},'广州市');
  assert.equal(query,'广州 '+title);
  const urls=links.map(row=>new URL(row.url));
  assert.deepEqual(urls.map(url=>url.hostname),['www.xiaohongshu.com','www.douyin.com','s.weibo.com','search.bilibili.com']);
  assert.equal(urls[0].searchParams.get('keyword'),query);
  assert.equal(decodeURIComponent(urls[1].pathname.slice('/search/'.length)),query);
  assert.equal(urls[2].searchParams.get('q'),query);
  assert.equal(urls[3].searchParams.get('keyword'),query);
  assert(urls.every(url=>!url.hash && !url.searchParams.has('url')));
  assert.equal(placeSearchLinks({title:' '},'北京').links.length,0);
});

test('canFindPlacePhoto allows named meal districts with parenthetical notes while skipping generic meals',()=>{
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'吉大片区午餐',place:{name:'吉大商圈（园林路一带餐饮）'}}),true);
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'公园前一带午餐'}),false);
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'龙井村特色茶餐',place:{name:'龙井村特色茶餐'}}),true);
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'宽窄巷子街区周边午餐'}),true);
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'大巴扎附近餐厅',place:{name:'大巴扎附近餐厅'}}),true);
  assert.equal(canFindPlacePhoto({kind:'REST',title:'二道桥周边休息',place:{name:'二道桥周边休息'}}),true);
  assert.equal(canFindPlacePhoto({kind:'MEAL',title:'附近某个村周边午餐'}),false);
});

test('the named Hangzhou tea stop has an attributed local area photo',()=>{
  const stop={kind:'MEAL',title:'龙井村特色茶餐'};
  const photo=photoForPlace(stop,'杭州市');
  assert.equal(photo.caption,'附近实景');
  assert.equal(photo.label,'杭州龙井村');
  assert.equal(photo.author,'Windmemories');
  assert.ok(existsSync(new URL(`./place-media/${photo.file}.jpg`,import.meta.url)));
  assert.equal(photoForPlace(stop,'广州'),null);
});
