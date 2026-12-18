import {escapeHTML as e} from './render.js?v=dashboard-audit-fixes-1';

export const MAX_ASSISTANT_MESSAGES = 6;

const CATEGORY_TO_KIND = {
  SIGHT: 'ATTRACTION',
  ATTRACTION: 'ATTRACTION',
  MEAL: 'MEAL',
  REST: 'REST',
  PERFORMANCE: 'PERFORMANCE',
  TRANSPORT: 'CUSTOM',
  OTHER: 'CUSTOM',
  CUSTOM: 'CUSTOM',
};

const EVENT_TO_SCENARIO = {
  DELAY: 'DELAY',
  RAIN: 'RAIN',
  QUEUE: 'QUEUE',
  PAUSE: 'REST',
  REST: 'REST',
};

export function createAssistantStore(maxMessages = MAX_ASSISTANT_MESSAGES) {
  const threads = new Map();
  const keyFor = (tripId, date) => (tripId && date ? `${tripId}:${date}` : null);
  return {
    get(tripId, date) {
      const key = keyFor(tripId, date);
      return key ? [...(threads.get(key) || [])] : [];
    },
    historyForRequest(tripId, date) {
      return this.get(tripId, date)
        .filter(item => item.role === 'user' || item.role === 'assistant')
        .slice(-maxMessages)
        .map(({role, content}) => ({role, content}));
    },
    append(tripId, date, message) {
      const key = keyFor(tripId, date);
      if (!key) return [];
      const next = [...(threads.get(key) || []), message].slice(-maxMessages);
      threads.set(key, next);
      return [...next];
    },
    clear(tripId, date) {
      const key = keyFor(tripId, date);
      if (key) threads.delete(key);
    },
    clearAll() {
      threads.clear();
    },
  };
}

export function shouldFallbackToAssistant(parsedOrError) {
  if (!parsedOrError) return false;
  if (parsedOrError.status && parsedOrError.status !== 'READY') return true;
  if (parsedOrError.clarificationNeeded) return true;
  const msg = String(parsedOrError.message || '');
  return /请一次说明一种调整|无法识别|未能识别|请补充/.test(msg);
}

export function buildReplacementStopChanges(stop, replacement) {
  if (!replacement || !String(replacement.title || '').trim()) {
    throw new Error('缺少替换景点名称。');
  }
  const title = String(replacement.title).trim().slice(0, 100);
  const placeName = String(replacement.placeName || title).trim().slice(0, 100);
  const address = String(replacement.address || '').trim().slice(0, 200);
  const kind = CATEGORY_TO_KIND[String(replacement.category || '').toUpperCase()] || stop?.kind || 'ATTRACTION';
  const indoor = typeof replacement.indoor === 'boolean' ? replacement.indoor : null;
  const notes = String(replacement.summary || replacement.notes || '').trim().slice(0, 2000);
  return {
    sourceType: 'USER',
    title,
    kind,
    place: {
      id: null,
      name: placeName,
      address,
      lat: null,
      lon: null,
      coordSystem: 'GCJ02',
      indoor,
      openingWindows: null,
    },
    notes,
  };
}

export function mapAssistantSimulation(action, dashboard) {
  const scenario = EVENT_TO_SCENARIO[String(action?.eventType || '').toUpperCase()] || 'DELAY';
  const params = {};
  if (scenario !== 'RAIN') {
    const minutes = Number(action?.minutes);
    params.minutes = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : (scenario === 'QUEUE' ? 45 : 30);
    const target = scenario === 'QUEUE'
      ? (dashboard?.next || dashboard?.current)
      : dashboard?.current;
    if (target?.id) params.targetStopId = target.id;
  }
  return {scenario, parameters: params};
}

export function assistantThreadHTML(messages = [], {canMutate = true, loading = false} = {}) {
  if (!messages.length && !loading) return '';
  const items = messages.map((msg, index) => {
    const isUser = msg.role === 'user';
    const action = !isUser && msg.suggestedAction ? msg.suggestedAction : null;
    const isLatest = index === messages.length - 1;
    const actionBtn = action && isLatest
      ? `<button type="button" class="assistant-action-btn" data-assistant-action-index="${index}"${action.type !== 'SIMULATE' && !canMutate ? ' disabled' : ''}>${e(action.label || '应用建议')}</button>`
      : '';
    return `<div class="assistant-msg ${isUser ? 'is-user' : 'is-ai'}"><div class="assistant-msg-text">${e(msg.content)}</div>${actionBtn}</div>`;
  }).join('');
  const pendingHTML = loading
    ? '<div class="assistant-msg is-ai is-loading" role="status" aria-live="polite">AI 助手思考中…</div>'
    : '';
  return `<div class="assistant-reply-head"><button type="button" class="assistant-clear-btn" data-action="assistant-clear">清空对话</button></div><div class="assistant-reply-list">${items}${pendingHTML}</div>`;
}

// Only a standalone confirmation can accept the most recent displayed plan.
export function confirmedPlan(messages,text){
  const last=messages.at(-1);
  if(last?.role!=='assistant'||last.suggestedAction?.type!=='PLAN_TRIP')return null;
  return /^(?:好的?[，, ]*)?(?:确认|确定|可以|(?:确认|确定)?(?:请|直接|帮我|就这样|按这个方案){0,3}(?:排进去|排入行程|加入行程|安排进去|保存行程))[。！!]*$/.test(text.trim()) ? last.suggestedAction : null;
}
