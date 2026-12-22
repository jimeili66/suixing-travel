let csrfToken = '';
export function setCsrfToken(value) { csrfToken = value || ''; }
export class ApiError extends Error {
  constructor(status, error = {}) {
    super(error.message || `请求失败（${status}）`);
    this.status = status;
    this.code = error.code;
    this.fieldErrors = error.fieldErrors;
    this.requestId = error.requestId;
  }
}
export async function api(path, {method = 'GET', body, signal} = {}) {
  const headers = {Accept:'application/json'};
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !multipart) headers['Content-Type'] = 'application/json';
  // Cover both response headers and body reads, including interrupted JSON streams.
  const controller=new AbortController();
  const abort=()=>controller.abort();
  if(signal?.aborted)abort();
  else signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,multipart?120000:method==='GET'?30000:100000);
  const combined=controller.signal;
  let response,payload;
  try {
    response = await fetch(`/api${path}`, {
      method, headers, credentials:'include', signal:combined,
      body:body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    });
    try{payload=await response.json();}
    catch(error){
      if(combined.aborted)throw error;
      payload={};
    }
  } catch (error) {
    if(combined.aborted && !signal?.aborted)throw new ApiError(504,{code:'REQUEST_TIMEOUT',
      message:method==='GET'?'加载超时，请检查网络后刷新。':'等待响应超时，请先刷新查看结果，再决定是否重试。'});
    if (error.name === 'AbortError') throw error;
    throw new ApiError(0, {code:'NETWORK_ERROR',message:'网络连接中断，请检查网络后刷新页面。'});
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
  if(!payload || typeof payload!=='object')payload={};
  if (!response.ok) throw new ApiError(response.status, payload.error);
  if (!Object.prototype.hasOwnProperty.call(payload, 'data')) {
    throw new ApiError(response.status, {code:'INVALID_RESPONSE',message:'服务返回格式异常，请刷新后重试。'});
  }
  return payload.data;
}

export function getTripRevisions(tripId, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/revisions`, options);
}

export function getTripRevision(tripId, revisionId, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/revisions/${encodeURIComponent(revisionId)}`, options);
}

export function restoreTripRevision(tripId, revisionId, expectedVersion, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/revisions/${encodeURIComponent(revisionId)}/restore`, {
    ...options,
    method: 'POST',
    body: {expectedVersion},
  });
}

export function askTripAssistant(tripId, payload, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/assistant`, {
    ...options,
    method: 'POST',
    body: payload,
  });
}

export function updateTripDateRange(tripId, payload, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/date-range`, {
    ...options,
    method: 'PATCH',
    body: payload,
  });
}

export function parseImportedGuide(tripId, text, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/import-guide`, {
    ...options,
    method: 'POST',
    body: { text },
  });
}

export function applyImportedGuide(tripId, payload, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/import-guide/apply`, {
    ...options,
    method: 'POST',
    body: payload,
  });
}

export function generatePackingList(tripId, date = null, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/packing-list/generate`, {
    ...options,
    method: 'POST',
    body: date ? { date } : {},
  });
}

export function getStopNearbyFood(tripId, stopId, options = {}) {
  return api(`/trips/${encodeURIComponent(tripId)}/stops/${encodeURIComponent(stopId)}/nearby-food`, {
    ...options,
    method: 'GET',
  });
}
