import {api} from './api.js';
import {loadMapSDK} from './maps.js?v=inline-map-20261116';
import {escapeHTML as e} from './render.js?v=dashboard-audit-fixes-1';

let cachedConfigPromise = null;

async function getAmapConfig(request) {
  if (!cachedConfigPromise) {
    cachedConfigPromise = Promise.resolve()
      .then(() => request('/maps/config?provider=amap'))
      .catch(() => null);
  }
  const config = await cachedConfigPromise;
  if (!config?.available || !config.browserKey) {
    cachedConfigPromise = null;
    return null;
  }
  return config;
}

export function normalizePoiItems(result) {
  const pois = result?.poiList?.pois;
  if (!Array.isArray(pois)) return [];
  const items = [];
  for (const poi of pois) {
    const name = String(poi?.name || '').trim();
    if (!name) continue;
    const loc = poi?.location;
    const lon = typeof loc?.getLng === 'function' ? loc.getLng() : Number(loc?.lng ?? loc?.lon);
    const lat = typeof loc?.getLat === 'function' ? loc.getLat() : Number(loc?.lat);
    const hasCoords = Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
    const addrParts = [poi?.adname, poi?.address].filter(v => typeof v === 'string' && v.trim());
    const address = [...new Set(addrParts)].join(' ');
    items.push({
      name,
      address,
      lat: hasCoords ? lat : null,
      lon: hasCoords ? lon : null,
    });
  }
  return items;
}

export function poiSuggestListHTML(items) {
  return items
    .map((item, index) => (
      `<button type="button" class="poi-suggest-item" role="option" data-poi-index="${index}">`
      + `<span class="poi-suggest-name">${e(item.name)}</span>`
      + (item.address ? `<span class="poi-suggest-addr">${e(item.address)}</span>` : '')
      + '</button>'
    ))
    .join('');
}

export function attachPoiAutocomplete(root, {
  city = '',
  request = api,
  loadSDK = loadMapSDK,
  debounceMs = 300,
} = {}) {
  const wrap = root?.querySelector('.poi-suggest-wrap');
  const input = wrap?.querySelector('input[name="placeName"]');
  const list = wrap?.querySelector('.poi-suggest-list');
  const form = root?.querySelector('form');
  if (!wrap || !input || !list || !form) return () => {};

  let timer = null;
  let seq = 0;
  let disposed = false;
  let currentItems = [];

  function hide() {
    currentItems = [];
    list.innerHTML = '';
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }

  function applyItem(item) {
    if (!item) return;
    input.value = item.name;
    if (form.elements.title && !form.elements.title.value.trim()) {
      form.elements.title.value = item.name;
    }
    if (form.elements.address && item.address) {
      form.elements.address.value = item.address;
    }
    if (item.lat != null && item.lon != null) {
      if (form.elements.lat) form.elements.lat.value = String(item.lat);
      if (form.elements.lon) form.elements.lon.value = String(item.lon);
      if (form.elements.coordSystem) form.elements.coordSystem.value = 'GCJ02';
    }
    hide();
  }

  async function search(keyword, token) {
    const config = await getAmapConfig(request);
    if (disposed || token !== seq || !config) return;
    let sdk;
    try {
      sdk = await loadSDK('amap', config);
    } catch {
      return;
    }
    if (disposed || token !== seq || !sdk?.PlaceSearch) return;
    const placeSearch = new sdk.PlaceSearch({
      city: city || '',
      citylimit: false,
      pageSize: 6,
    });
    placeSearch.search(keyword, (status, result) => {
      if (disposed || token !== seq) return;
      if (status !== 'complete') {
        hide();
        return;
      }
      const items = normalizePoiItems(result);
      if (!items.length) {
        hide();
        return;
      }
      currentItems = items;
      list.innerHTML = poiSuggestListHTML(items);
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    });
  }

  const onInput = () => {
    clearTimeout(timer);
    const keyword = input.value.trim();
    if (keyword.length < 2) {
      ++seq;
      hide();
      return;
    }
    const token = ++seq;
    timer = setTimeout(() => {
      void search(keyword, token);
    }, debounceMs);
  };

  const onListMouseDown = event => {
    const btn = event.target.closest?.('.poi-suggest-item');
    if (!btn) return;
    event.preventDefault();
    const index = Number(btn.dataset.poiIndex);
    applyItem(currentItems[index]);
  };

  const onKeyDown = event => {
    if (event.key === 'Escape' && !list.hidden) {
      event.stopPropagation();
      hide();
    }
  };

  const onOutsideClick = event => {
    if (!wrap.contains(event.target)) hide();
  };

  input.setAttribute('autocomplete', 'off');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeyDown);
  list.addEventListener('mousedown', onListMouseDown);
  root.addEventListener('click', onOutsideClick);

  return () => {
    disposed = true;
    ++seq;
    clearTimeout(timer);
    input.removeEventListener('input', onInput);
    input.removeEventListener('keydown', onKeyDown);
    list.removeEventListener('mousedown', onListMouseDown);
    root.removeEventListener('click', onOutsideClick);
  };
}
