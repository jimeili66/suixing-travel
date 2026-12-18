import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isValidPlacePhoto,mountPlacePhotoLookup} from './place-photo-lookup.js';

const IMAGE_ID='a'.repeat(64);
const PATH='/trips/t1/stops/s1/photo';
const VALID_BASE={status:'AVAILABLE',imageId:IMAGE_ID,src:`/api${PATH}/${IMAGE_ID}`};

test('checks the full timeline before retrying only its missing photos',async()=>{
  const calls=[];
  const labels={success:{},missing:{},checked:{},slow:{}};
  const nodes=Object.entries(labels).map(([id,label])=>({
    dataset:{photoLookup:id},isConnected:true,
    querySelector:selector=>selector==='[data-photo-label]'?label:null,
  }));
  let finishSlow;
  let finishRetry;
  const good=path=>({...VALID_BASE,src:`/api${path}/${IMAGE_ID}`,
    sourceUrl:'https://commons.wikimedia.org/wiki/File:Photo.jpg',
    licenseUrl:'https://creativecommons.org/licenses/by/2.0/'});
  const request=path=>{
    calls.push(path);
    if(path.endsWith('success/photo'))return Promise.resolve(good(path));
    if(path.endsWith('checked/photo'))return Promise.resolve({status:'NOT_FOUND',rechecked:true});
    if(path.endsWith('slow/photo'))return new Promise(resolve=>{finishSlow=()=>resolve(good(path));});
    if(path.endsWith('missing/photo?recheck=true'))return new Promise(resolve=>{finishRetry=resolve;});
    return Promise.resolve({status:'NOT_FOUND'});
  };
  mountPlacePhotoLookup({request,context:()=>({accountId:'a1',tripId:'t1',version:1}),root:{
    body:{}, defaultView:{MutationObserver:class{observe(){}}},
    querySelectorAll:()=>nodes,
  }});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  await settle();
  assert.equal(calls.length,4);
  assert.ok(calls.every(path=>!path.includes('recheck')));
  finishSlow();
  await settle();
  assert.equal(calls[4],'/trips/t1/stops/missing/photo?recheck=true');
  assert.match(labels.missing.textContent,/补查/);
  finishRetry({status:'NOT_FOUND',rechecked:true});
  await settle();
  assert.equal(calls.length,5);
  assert.equal(labels.missing.textContent,'暂无实景照片');
});

test('awaits the rendered images, retries a failed image once and publishes the recovered photo',async()=>{
  const requests=[],shown=[],loadUrls=[];
  const labels=[{parentElement:{hidden:false}},{parentElement:{hidden:false}}];
  const nodes=labels.map((label,index)=>({
    dataset:{photoLookup:`stop-${index}`},isConnected:true,append(){},
    querySelector:selector=>selector==='[data-photo-label]'?label:{prepend(){}},
  }));
  let finishImage;
  mountPlacePhotoLookup({
    context:()=>({accountId:'a1',tripId:'t1',version:1}),
    onPhoto:(photo,_ctx,id)=>shown.push([id,photo.src]),
    request:async path=>{
      requests.push(path);
      return {...VALID_BASE,src:`/api${path.split('?')[0]}/${IMAGE_ID}`,
        sourceUrl:'https://commons.wikimedia.org/wiki/File:Photo.jpg',
        licenseUrl:'https://creativecommons.org/licenses/by/2.0/'};
    },
    root:{
      body:{},defaultView:{MutationObserver:class{observe(){}}},querySelectorAll:()=>nodes,
      createElement:tag=>tag==='img'?{
        dataset:{},remove(){},removeAttribute(){},
        set src(url){this.url=url;loadUrls.push(url);},
        decode(){
          if(this.url.includes('stop-1'))return new Promise(resolve=>{finishImage=resolve;});
          return this.url.includes('loadRetry')?Promise.resolve():Promise.reject(new Error('Image unavailable'));
        },
      }:{append(){}},
    },
  });
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  await settle();
  assert.deepEqual(requests,['/trips/t1/stops/stop-0/photo','/trips/t1/stops/stop-1/photo']);
  finishImage();
  await settle();
  assert.equal(requests[2],`/trips/t1/stops/stop-0/photo?recheck=true&failedImageId=${IMAGE_ID}`);
  assert.equal(requests.length,3);
  assert.match(loadUrls[2],/stop-0\/photo\/.+\?loadRetry=1$/);
  assert.deepEqual(shown.map(([id])=>id),['stop-1','stop-0']);
  assert.ok(labels.every(label=>label.parentElement.hidden));
});

test('leaves a working cached image alone and retries its id on a later browser error',async()=>{
  const calls=[];
  let onError;
  const label={parentElement:{hidden:true}};
  const node={dataset:{photoLookup:'s1',photoExisting:'true',photoImageId:IMAGE_ID},isConnected:true,
    querySelector:selector=>selector==='[data-photo-label]'?label:selector==='[data-place-photo]'?image:null};
  const image={complete:true,naturalWidth:640,remove(){},closest:()=>node,matches:()=>true};
  mountPlacePhotoLookup({context:()=>({accountId:'a1',tripId:'t1',version:1}),
    request:async path=>{calls.push(path);return {status:'NOT_FOUND'};},
    root:{body:{},defaultView:{MutationObserver:class{observe(){}}},querySelectorAll:()=>[node],
      addEventListener(type,fn){if(type==='error')onError=fn;}},
  });
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  await settle();
  assert.deepEqual(calls,[]);
  image.naturalWidth=0;
  onError({target:image});onError({target:image});
  await settle();
  assert.deepEqual(calls,[`${PATH}?recheck=true&failedImageId=${IMAGE_ID}`]);
  assert.equal(label.parentElement.hidden,false);
});

test('isValidPlacePhoto accepts Wikimedia, Baidu Baike and Amap HTTPS attributions',()=>{
  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://commons.wikimedia.org/wiki/File:Zhuhai.jpg',
    licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
  },PATH),true);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://baike.baidu.com/item/%E9%A6%99%E7%82%89%E6%B9%BE%E6%B2%99%E6%BB%A9',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),true);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://baike.baidu.com/subview/16632/16632.htm',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),true);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://ditu.amap.com/detail/B00155M74A',
    licenseUrl:'https://www.amap.com/',
  },PATH),true);
});

test('isValidPlacePhoto rejects untrusted URLs, non-HTTPS schemes, and mismatched src/imageId',()=>{
  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    status:'NOT_FOUND',
    sourceUrl:'https://baike.baidu.com/item/A',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    imageId:'short',
    src:`/api${PATH}/short`,
    sourceUrl:'https://baike.baidu.com/item/A',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    src:`/api/trips/t1/stops/other/photo/${IMAGE_ID}`,
    sourceUrl:'https://baike.baidu.com/item/A',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'http://baike.baidu.com/item/A',
    licenseUrl:'https://baike.baidu.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'javascript:alert(1)',
    licenseUrl:'https://www.amap.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://evil.example.com/photo.jpg',
    licenseUrl:'https://www.amap.com/',
  },PATH),false);

  assert.equal(isValidPlacePhoto({
    ...VALID_BASE,
    sourceUrl:'https://commons.wikimedia.org/wiki/File:Test.jpg',
    licenseUrl:'https://creativecommons.org/licenses/by-nc/4.0/',
  },PATH),false);
});

test('limits concurrent place lookups according to connection quality',async()=>{
  for(const [connection,limit] of [[undefined,5],[{effectiveType:'4g'},6],[{effectiveType:'2g'},2],[{saveData:true},2]]){
    const nodes=Array.from({length:9},(_,i)=>({dataset:{photoLookup:String(i)},isConnected:true,querySelector:()=>({})}));
    let active=0,peak=0,count=0;
    mountPlacePhotoLookup({context:()=>({accountId:'a',tripId:'t',version:1}),root:{
      body:{},defaultView:{navigator:{connection},MutationObserver:class{observe(){}}},querySelectorAll:()=>nodes,
    },request:async()=>{
      count++;peak=Math.max(peak,++active);
      await Promise.resolve();active--;
      return {status:'NOT_FOUND',rechecked:true};
    }});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(peak,limit);
    assert.equal(count,9);
  }
});
