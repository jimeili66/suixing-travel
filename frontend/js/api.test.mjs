import {test} from 'node:test';
import assert from 'node:assert/strict';
import {api, setCsrfToken, ApiError} from './api.js';

test('authenticated JSON writes include session and CSRF while GET does not', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({url, options});
    return {ok:true, status:200, json:async () => ({data:{saved:true}})};
  };
  setCsrfToken('private-token');
  assert.deepEqual(await api('/trips/1', {method:'PATCH', body:{expectedVersion:2}}), {saved:true});
  assert.equal(calls[0].url, '/api/trips/1');
  assert.equal(calls[0].options.credentials, 'include');
  assert.equal(calls[0].options.headers['X-CSRF-Token'], 'private-token');
  assert.equal(calls[0].options.body, '{"expectedVersion":2}');
  await api('/trips');
  assert.equal(calls[1].options.headers['X-CSRF-Token'], undefined);
});

test('version errors remain explicit and never become fabricated success', async () => {
  globalThis.fetch = async () => ({ok:false,status:409,json:async () => ({error:{code:'VERSION_CONFLICT',message:'版本冲突'}})});
  await assert.rejects(api('/trips/1'), e => e instanceof ApiError && e.status === 409 && e.code === 'VERSION_CONFLICT');
});

test('multipart keeps native content type and includes CSRF', async () => {
  let request;
  globalThis.fetch = async (_, options) => {request=options; return {ok:true,status:200,json:async()=>({data:null})};};
  const form = new FormData();
  form.append('file', new Blob(['x'], {type:'application/pdf'}), 'ticket.pdf');
  await api('/trips/1/stops/2/ticket', {method:'POST', body:form});
  assert.equal(request.body, form);
  assert.equal(request.headers['Content-Type'], undefined);
  assert.equal(request.headers['X-CSRF-Token'], 'private-token');
});

test('interrupted save response never becomes a successful write',async()=>{
  globalThis.fetch=async()=>({ok:true,status:200,json:async()=>null});
  await assert.rejects(api('/trips/t',{method:'POST'}),err=>err.code==='INVALID_RESPONSE');
});
test('caller cancellation interrupts pending reads',async()=>{
  const request=new AbortController();
  globalThis.fetch=async(_,options)=>new Promise((_,reject)=>{
    options.signal.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError')));
  });
  const pending=api('/trips/t',{signal:request.signal});
  request.abort();
  await assert.rejects(pending,{name:'AbortError'});
});
