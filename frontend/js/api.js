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
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method, headers, credentials:'include', signal,
      body:body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError(0, {code:'NETWORK_ERROR',message:'无法连接服务，请检查本地服务是否已启动后重试。'});
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, payload.error);
  if (!Object.prototype.hasOwnProperty.call(payload, 'data')) {
    throw new ApiError(response.status, {code:'INVALID_RESPONSE',message:'服务返回格式异常，请刷新后重试。'});
  }
  return payload.data;
}
