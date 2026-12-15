import {api} from './api.js';

const byId = id => document.getElementById(id);
const form = byId('account-search');
const search = form.querySelector('button[type="submit"]');
const input = byId('account-query');
const count = byId('account-count');
const message = byId('account-message');
const status = byId('status');
const statusLink = byId('status-link');
const retry = byId('retry');
const table = byId('account-table');
const rows = byId('account-rows');
const pages = byId('account-pages');
const previous = byId('previous');
const next = byId('next');
const pageLabel = byId('page-label');
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});
let query = '';
let page = 1;
let lastRequestedPage = 1;
let pending = false;

function userRow(user) {
  const row = document.createElement('tr');
  row.insertCell().textContent = user.username;
  row.insertCell().textContent = user.displayName || '—';
  const cell = row.insertCell();
  const date = new Date(user.createdAt);
  if (Number.isNaN(date.valueOf())) {
    cell.textContent = '—';
  } else {
    const time = document.createElement('time');
    time.dateTime = user.createdAt;
    time.textContent = timeFormat.format(date);
    cell.append(time);
  }
  return row;
}

async function load(requestedPage = 1) {
  if (pending) return;
  pending = true;
  lastRequestedPage = requestedPage;
  search.disabled = previous.disabled = next.disabled = retry.disabled = true;
  message.hidden = false;
  status.textContent = '正在读取账号…';
  statusLink.hidden = retry.hidden = true;
  try {
    const params = new URLSearchParams({q: query, page: String(requestedPage)});
    const data = await api(`/admin/users?${params}`);
    page = data.page;
    const pageCount = Math.max(1, Math.ceil(data.total / data.pageSize));
    count.textContent = query ? `匹配 ${data.total} 个账号` : `共 ${data.total} 个注册账号`;
    pageLabel.textContent = `第 ${page} / ${pageCount} 页`;
    rows.replaceChildren(...data.users.map(userRow));
    form.hidden = count.hidden = false;
    table.hidden = data.users.length === 0;
    pages.hidden = pageCount === 1;
    previous.disabled = page <= 1;
    next.disabled = page >= pageCount;
    message.hidden = data.users.length > 0;
    status.textContent = query ? '没有找到匹配的账号。' : '还没有正式注册的账号。';
  } catch (error) {
    rows.replaceChildren();
    table.hidden = pages.hidden = count.hidden = true;
    if (error.status === 401 || error.status === 403) {
      form.hidden = true;
      status.textContent = error.status === 401 ? '请先登录随行智旅。' : '当前账号没有管理员权限。';
      statusLink.hidden = false;
    } else {
      status.textContent = '账号列表加载失败，请重试。';
      retry.hidden = false;
    }
  } finally {
    pending = false;
    search.disabled = retry.disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (pending) return;
  query = input.value.trim();
  page = 1;
  void load();
});
previous.addEventListener('click', () => { void load(page - 1); });
next.addEventListener('click', () => { void load(page + 1); });
retry.addEventListener('click', () => { void load(lastRequestedPage); });
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});
void load();
