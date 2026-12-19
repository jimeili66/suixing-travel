"""Look up a matching public place article and cache its photo."""
import io
import json
import os
import re
import time
import unicodedata
from contextlib import contextmanager
from functools import partial
from hashlib import sha256
from html import unescape
from pathlib import Path
from threading import Event, Lock
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

import httpx
from fastapi import Depends, Query, Request as APIRequest
from fastapi.responses import FileResponse, Response
from PIL import Image

from .database import ROOT
from .store import fail, find_stop

WIKI = 'https://zh.wikipedia.org/w/api.php'
COMMONS = 'https://commons.wikimedia.org/w/api.php'
APP_ID = 'SuixingTravel/1.0 (local trip planner; Wikimedia Commons photo lookup)'
HEADERS = {'User-Agent': APP_ID, 'Api-User-Agent': APP_ID}
MAX_BYTES = 3 * 1024 * 1024
# Shared across users. Slow upstreams must not create a pool per stop.
_PHOTO_WORKERS = ThreadPoolExecutor(max_workers=10, thread_name_prefix='place-photo')
_SOURCE_DELAY = 0.35
_SEARCH_BUDGET = 8.0
_SOURCE_ERRORS = (httpx.HTTPError, OSError, ValueError, AttributeError, IndexError,
                  KeyError, TypeError, Image.DecompressionBombError)
GENERIC = re.compile(r'就近|一带|周边|尚未|待定|老字号茶楼|特色茶餐|午茶午餐|\bMOCK\b', re.I)
MEAL_AREA_RE = re.compile(
    r'([\u3400-\u9fff·]{1,24}?(?:地铁站|步行街|街区|片区|景区|商圈|公园|古镇|村|路|巴扎|桥|广场|大道|大街|巷|胡同|坊|寺|庙|塔|山|湖|江|河|海|湾|岛|滩|门|楼|馆|院|宫|园|城|镇|市场|夜市|码头|口))'
    r'(?:(?:附近|周边|一带)?(?:特色茶餐|午茶午餐|午餐|晚餐|早餐|用餐|午饭|晚饭|小吃|餐饮|茶歇|休息|小憩|歇脚|自由活动)|(?:附近|周边|一带)(?:餐厅|饭店|美食|茶馆|咖啡馆|咖啡))'
)
BRANCH_RE = re.compile(r'展区|馆区|分馆|分店|门店')
ACTIVITY_SUFFIX_RE = re.compile(r'(?:夜景打卡|实景演出|散步|漫步|游览|参观|打卡|拍照|休息|茶歇|午餐|晚餐|早餐|午饭|晚饭|用餐|吃饭|夜景|演出)$')
AREA_SUFFIX_RE = re.compile(r'(?:历史街区|风景区|片区|商圈|景区)$')
AMAP_GENERIC_SUFFIX_RE = re.compile(
    r'(?:历史街区|风景区|旅游区|大剧院|博物馆|纪念馆|美术馆|体育馆|实景演出|公园|剧院|广场|大厦|酒店|餐厅|饭店|景区|街区|街道|商圈|片区|沙滩|海滩|演出)$'
)
AMAP_AUX_POI_RE = re.compile(r'停车场|停车库|出入口|公交站|地铁站|售票处|洗手间|卫生间|公厕')


def _amap_webservice_key():
    if 'AMAP_WEBSERVICE_KEY' in os.environ:
        return os.environ['AMAP_WEBSERVICE_KEY'].strip()
    try:
        for line in (ROOT / '.env').read_text(encoding='utf-8-sig').splitlines():
            key, sep, val = line.partition('=')
            if sep and key.strip() == 'AMAP_WEBSERVICE_KEY':
                return val.strip().strip('"').strip("'")
    except (OSError, UnicodeError):
        pass
    return ''


def approved_credit(data):
    def field(key):
        value = data.get(key, {}).get('value', '')
        return value if isinstance(value, str) else ''
    url = field('LicenseUrl')
    match = re.fullmatch(r'https?://creativecommons\.org/(licenses/(by(?:-sa)?)/([1-4]\.0)|publicdomain/(zero)/(1\.0))(?:/[^?#]*)?', url)
    if not match:
        return None
    tag, version = (match[2], match[3]) if match[2] else (match[4], match[5])
    artist = ' '.join(unescape(re.sub(r'<[^>]+>', ' ', field('Artist'))).split())[:180]
    if not artist and tag != 'zero':
        return None
    return {'author': artist or 'Wikimedia Commons', 'license': f'CC {tag.upper()} {version}' if tag != 'zero' else 'CC0 1.0',
            'licenseUrl': f'https://creativecommons.org/{match[1]}/'}


def _name(value):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', value or '')).strip()


def _photo_region(city, stop):
    # A province-wide itinerary can contain branches in several cities.
    region = _name(city).removesuffix('市')
    province = region.removesuffix('省')
    if province not in '河北 山西 辽宁 吉林 黑龙江 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 海南 四川 贵州 云南 陕西 甘肃 青海 台湾'.split():
        return region
    address = _name((stop.get('place') or {}).get('address'))
    match = re.match(rf'^(?:{province}省?)?([一-鿿]{{2,8}}?)市', address)
    if match and not re.search(r'省|自治区|特别行政区', match[1]):
        return match[1]
    return region


def _strip_parens(value):
    return re.sub(r'[（(][^）)]*[）)]', '', value or '').strip()


def _meal_area(stop):
    if stop.get('kind') not in ('MEAL', 'REST'):
        return None
    title = _strip_parens(stop.get('title'))
    place = _strip_parens((stop.get('place') or {}).get('name'))
    place_match = MEAL_AREA_RE.fullmatch(place) if place else None
    title_match = MEAL_AREA_RE.fullmatch(title) if title else None
    match = place_match if (place and (GENERIC.search(place) or place_match)) else title_match
    if not match:
        return None
    area = match[1]
    if (GENERIC.search(area) or area.startswith(('某', '附近', '当地'))
            or (place and place != area and not GENERIC.search(place) and not place_match)):
        return None
    return area


def _query_names(stop):
    if stop.get('kind') not in ('ATTRACTION', 'REST', 'MEAL', 'PERFORMANCE'):
        return []
    title = (stop.get('title') or '').strip()
    place = ((stop.get('place') or {}).get('name') or '').strip()
    # When a saved title names a particular branch, do not fall back to its generic parent.
    is_branch = BRANCH_RE.search(title) and (not BRANCH_RE.search(place) or _name(place) not in _name(title))
    if is_branch:
        if GENERIC.search(title):
            return []
        names = [title]
    else:
        place_clean = _strip_parens(place) if place and not BRANCH_RE.search(place) else place
        area = _meal_area(stop)
        if area:
            return [area]
        if GENERIC.search(place_clean or title):
            return []
        effective_place = place_clean if place and GENERIC.search(place) else place
        names = [effective_place, title]
    return list(dict.fromkeys(name for name in names if 2 <= len(name) <= 100 and '|' not in name and not GENERIC.search(name)))


def _expanded_search_names(names):
    candidates = list(names)
    area_fallbacks = []

    def add_primary(item):
        cleaned = (item or '').strip()
        if cleaned and not GENERIC.search(cleaned):
            candidates.append(cleaned)

    def add_area_fallback(item):
        stripped = AREA_SUFFIX_RE.sub('', (item or '').strip()).strip()
        if len(stripped) >= 2 and not GENERIC.search(stripped):
            area_fallbacks.append(stripped)

    for raw in names:
        if BRANCH_RE.search(raw):
            continue
        no_parens = _strip_parens(raw)
        add_primary(no_parens)
        for quoted in re.findall(r'《([^》]+)》', raw):
            add_primary(quoted)
        parts = [p.strip() for p in re.split(r'[：:]', no_parens or raw) if len(p.strip()) >= 2]
        if len(parts) >= 2:
            for part in parts:
                add_primary(part)
                add_primary(ACTIVITY_SUFFIX_RE.sub('', part))
        for item in (raw, no_parens):
            if not item:
                continue
            no_act = ACTIVITY_SUFFIX_RE.sub('', item).strip()
            add_primary(no_act)
            split_match = re.fullmatch(r'(.{2,}?)[看赏登逛游](.{2,})', no_act or item)
            if split_match:
                add_primary(split_match[1])
                add_primary(split_match[2])
            add_area_fallback(no_act or item)
        add_area_fallback(no_parens or raw)

    candidates.extend(area_fallbacks)
    return list(dict.fromkeys(c for c in candidates if 2 <= len(c) <= 60 and '|' not in c and not GENERIC.search(c)))


def _matches_search_title(title, region, names):
    def normalized(value):
        return re.sub(r'[\W_]', '', _name(value)).removeprefix(region)

    candidate = normalized(title)
    return any(len(name) >= 2 and name in candidate for name in map(normalized, names))


def _flatten_text(value):
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        out = []
        for item in value:
            out.extend(_flatten_text(item))
        return out
    if isinstance(value, dict):
        out = []
        for item in value.values():
            out.extend(_flatten_text(item))
        return out
    return []


def _baike_matches_region(data, region):
    if not isinstance(data, dict) or not region:
        return False
    parts = [
        data.get('title') or '',
        data.get('desc') or '',
        data.get('abstract') or '',
        *_flatten_text(data.get('card') or []),
    ]
    return region in _name(' '.join(str(p) for p in parts if p))


def _amap_poi_matches(poi, query, region):
    if not isinstance(poi, dict) or not region:
        return False
    cityname = _name(poi.get('cityname') or '')
    adname = _name(poi.get('adname') or '')
    if cityname and region not in cityname and region not in adname:
        return False
    raw_poi = _name(poi.get('name') or '')
    raw_q = _name(query)
    if AMAP_AUX_POI_RE.search(raw_poi) and not AMAP_AUX_POI_RE.search(raw_q):
        return False
    poi_name = re.sub(r'[（()）《》·•\-\s]+', '', raw_poi)
    q_name = re.sub(r'[（()）《》·•\-\s]+', '', raw_q)
    if len(poi_name) < 2 or len(q_name) < 2:
        return False
    stem = q_name
    if stem.startswith(region) and len(stem) - len(region) >= 2:
        stem = stem[len(region):]
    stripped = AMAP_GENERIC_SUFFIX_RE.sub('', stem)
    if len(stripped) >= 2:
        stem = stripped
    return stem in poi_name or (len(poi_name) >= 3 and not AMAP_GENERIC_SUFFIX_RE.fullmatch(poi_name) and poi_name in q_name)


def _trusted_image_url(value):
    try:
        url = urlsplit(value)
        return (url.scheme == 'https' and url.netloc in ('upload.wikimedia.org', 'thumb.wikimedia.org')
                and url.path.startswith('/wikipedia/commons/') and not url.fragment)
    except (ValueError, TypeError, AttributeError):
        return False


def _trusted_amap_image_url(value):
    try:
        url = urlsplit(value)
        if url.scheme not in ('http', 'https') or url.username or url.password or url.fragment:
            return False
        host = (url.hostname or '').lower()
        return host in ('store.is.autonavi.com', 'aos-cdn-image.amap.com', 'img.alicdn.com') or host.endswith(('.autonavi.com', '.amap.com'))
    except (ValueError, TypeError, AttributeError):
        return False


def _photo_quality_score(raw_bytes):
    """Score real photo bytes by resolution and panoramic landscape framing."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as im:
            w, h = im.size
    except (OSError, ValueError, Image.DecompressionBombError):
        return 999.0, True
    ratio = w / max(1, h)
    if 1.45 <= ratio <= 2.6:
        pano_bonus = 2.8
    elif 1.22 <= ratio < 1.45:
        pano_bonus = 1.9
    elif 0.95 <= ratio < 1.22:
        pano_bonus = 1.0
    else:
        pano_bonus = 0.4
    score = (min(w * h, 1920 * 1280) / 100000.0) * pano_bonus
    is_hd_pano = w >= 960 and 1.3 <= ratio <= 2.6
    return score, is_hd_pano


def _validated_jpeg_bytes(raw_bytes):
    if not raw_bytes or len(raw_bytes) > MAX_BYTES:
        return None
    with Image.open(io.BytesIO(raw_bytes)) as img:
        if img.format not in ('JPEG', 'MPO', 'PNG', 'WEBP') or img.width < 280 or img.height < 180 or img.width * img.height > 8_000_000:
            return None
        img.load()
        if img.format != 'JPEG':
            buf = io.BytesIO()
            img.convert('RGB').save(buf, format='JPEG', quality=88)
            return buf.getvalue()
        return raw_bytes


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class PlacePhotos:
    def __init__(self, root, transport=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.transport = transport
        self._lookup_locks = tuple(Lock() for _ in range(64))
        self._wiki_blocked_until = 0.0

    def _key(self, city, stop):
        return self._region_key(_photo_region(city, stop), stop)

    @staticmethod
    def _region_key(region, stop):
        return sha256(json.dumps([region, _query_names(stop)], ensure_ascii=False).encode()).hexdigest()

    def _record_key(self, city, stop):
        key = self._key(city, stop)
        old_region = _name(city).removesuffix('市')
        region = _photo_region(city, stop)
        if region != old_region and not (self.root / f'{key}.json').exists():
            # Only reuse a legacy province-wide photo if its label identifies the city.
            legacy = self._region_key(old_region, stop)
            try:
                data = json.loads((self.root / f'{legacy}.json').read_text(encoding='utf8'))
                if data.get('status') == 'AVAILABLE' and region in _name(data.get('label')):
                    return legacy
            except (OSError, ValueError, TypeError, AttributeError):
                pass
        return key

    def cached(self, city, stop, *, recheck=False, failed_image_id=None):
        key = self._record_key(city, stop)
        try:
            record = self.root / f'{key}.json'
            value = json.loads(record.read_text(encoding='utf-8'))
            age = time.time() - record.stat().st_mtime
            if value.get('status') == 'AVAILABLE':
                image_id = value['imageId']
                path = self.image(city, stop, image_id)
                if not path:
                    return None
                if recheck and image_id == failed_image_id:
                    with path.open('rb') as jpg:
                        if sha256(jpg.read(MAX_BYTES + 1)).hexdigest() != image_id:
                            return None
                return value
            if recheck and not value.get('rechecked'):
                return None
            if value.get('status') == 'NOT_FOUND' and age < 15 * 60:
                return value
            if value.get('status') == 'UNAVAILABLE' and age < 120:
                return value
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            pass
        return None

    def attach_saved(self, dashboard):
        trip = dashboard['trip']
        for stop in dashboard['stops']:
            photo = self.cached(trip['city'], stop)
            if photo and photo.get('status') == 'AVAILABLE':
                stop['photo'] = photo_with_url(photo, trip['id'], stop)
        return dashboard

    def image(self, city, stop, image_id):
        if not re.fullmatch(r'[0-9a-f]{64}', image_id):
            return None
        path = self.root / f'{self._record_key(city, stop)}-{image_id}.jpg'
        return path if path.is_file() else None

    def _save(self, city, stop, value, jpg=None):
        key = self._key(city, stop)
        if jpg:
            image_id=sha256(jpg).hexdigest()
            value = {**value, 'imageId': image_id}
            temp=self.root / f'{uuid4().hex}.tmp'
            try:
                temp.write_bytes(jpg)
                temp.replace(self.root / f'{key}-{image_id}.jpg')
            finally:
                temp.unlink(missing_ok=True)
        temp=self.root / f'{uuid4().hex}.tmp'
        try:
            temp.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
            temp.replace(self.root / f'{key}.json')
        finally:
            temp.unlink(missing_ok=True)
        return value

    def lookup(self, city, stop, *, recheck=False, failed_image_id=None):
        names = _query_names(stop)
        region = _photo_region(city, stop)
        if not names or len(region) < 2:
            return {'status': 'NOT_FOUND'}
        bucket = int(self._key(city, stop)[:2], 16) % len(self._lookup_locks)
        with self._lookup_locks[bucket]:
            hit = self.cached(city, stop, recheck=recheck, failed_image_id=failed_image_id)
            if hit is not None:
                return hit
            first_pass = self.cached(city, stop) if recheck else None
            try_fallback = self.transport is None and (first_pass or {}).get('status') != 'NOT_FOUND'
            return self._search(city, stop, region, names, recheck=recheck, try_fallback=try_fallback)

    def _search(self, city, stop, region, names, *, recheck, try_fallback):
        search_names = _expanded_search_names(names) or names
        recheck_marker = {'rechecked': True} if recheck else {}
        # Give the primary source a head start. Only this caller can publish a
        # result, even when a losing request is already downloading an image.
        stop_search = Event()
        deadline = time.monotonic() + _SEARCH_BUDGET
        pending = set()
        unavailable = False
        sources = []
        if try_fallback:
            sources.extend([self._lookup_amap, self._lookup_baike])
        if self.transport is not None or time.monotonic() >= self._wiki_blocked_until:
            sources.append(partial(self._lookup_wiki, recheck=recheck))
        else:
            unavailable = True

        def fetch(source):
            if not stop_search.is_set():
                return source(region, search_names, stop_search)

        best_hit = None
        best_score = -1.0
        try:
            while pending or sources:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    if best_hit is None:
                        unavailable = True
                    break
                if sources:
                    pending.add(_PHOTO_WORKERS.submit(fetch, sources.pop(0)))
                delay = min(_SOURCE_DELAY, remaining) if sources else remaining
                ready, pending = wait(pending, timeout=delay, return_when=FIRST_COMPLETED)
                for task in ready:
                    try:
                        hit = task.result()
                    except _SOURCE_ERRORS:
                        unavailable = True
                        continue
                    if hit:
                        score, is_hd_pano = _photo_quality_score(hit[1])
                        if best_hit is None or score > best_score:
                            best_hit, best_score = hit, score
                        if is_hd_pano:
                            stop_search.set()
                            return self._save(city, stop, *best_hit)
                        # Keep this photo as guaranteed fallback while giving other sources
                        # up to 1.8s to return a sharper, wider panoramic landscape photo.
                        deadline = min(deadline, time.monotonic() + 1.8)
                        while sources:
                            pending.add(_PHOTO_WORKERS.submit(fetch, sources.pop(0)))
        finally:
            stop_search.set()
            for task in pending:
                task.cancel()
        if best_hit is not None:
            return self._save(city, stop, *best_hit)
        result = {'status': 'UNAVAILABLE' if unavailable else 'NOT_FOUND', **recheck_marker}
        try:
            return self._save(city, stop, result)
        except OSError:
            return {'status': 'UNAVAILABLE', **recheck_marker}

    def _lookup_wiki(self, region, search_names, cancelled, *, recheck):
        query = {'titles': '|'.join(search_names[:5])}
        if recheck:
            subject = search_names[0].replace('"', ' ')
            query = {'generator': 'search', 'gsrsearch': f'{region} "{subject}"', 'gsrnamespace': 0, 'gsrlimit': 6, 'exlimit': 6}
        try:
            with httpx.Client(transport=self.transport, headers=HEADERS, timeout=4.0, follow_redirects=False) if self.transport else self._opener() as client:
                payload=self._get_json(client,WIKI,{'action':'query','format':'json','formatversion':2,'redirects':1,
                    'variant':'zh-cn','prop':'pageimages|extracts|pageprops','ppprop':'disambiguation',
                    'piprop':'name','pilicense':'free','exintro':1,'explaintext':1,'exsentences':5,**query})
                if 'error' in payload:
                    raise ValueError('Wikipedia error')
                pages=payload.get('query',{}).get('pages',[])
                candidates=[p for p in pages if p.get('ns')==0 and p.get('pageimage') and 'disambiguation' not in p.get('pageprops',{})
                            and region in _name(f"{p.get('title','')} {p.get('extract','')}")
                            and (not recheck or _matches_search_title(p.get('title',''), region, search_names))]
                download_unavailable = False
                for page in candidates[:2]:
                    if cancelled.is_set(): return None
                    file_title='File:' + page['pageimage']
                    result=self._get_json(client,COMMONS,{'action':'query','format':'json','formatversion':2,'titles':file_title,'redirects':1,
                        'prop':'imageinfo','iiprop':'url|mime|extmetadata','iiurlwidth':1600,'iiextmetadatafilter':'Artist|LicenseUrl'})
                    if 'error' in result:
                        raise ValueError('Commons error')
                    for entry in result.get('query',{}).get('pages',[])[:1]:
                        rows=entry.get('imageinfo',[])
                        if not rows:
                            continue
                        image=rows[0]
                        credit=approved_credit(image.get('extmetadata',{}))
                        if not credit or not entry.get('title','').startswith('File:') or image.get('mime')!='image/jpeg':
                            continue
                        for url in dict.fromkeys((image.get('thumburl'), image.get('url'))):
                            if cancelled.is_set(): return None
                            if not _trusted_image_url(url):
                                continue
                            try:
                                photo = self._download(client, url)
                            except (httpx.HTTPError, OSError, ValueError, Image.DecompressionBombError):
                                download_unavailable = True
                                continue
                            if photo:
                                source='https://commons.wikimedia.org/wiki/' + quote(entry['title'].replace(' ','_'),safe=':')
                                return {'status':'AVAILABLE','sourceUrl':source,'label':page['title'],**credit}, photo
        except _SOURCE_ERRORS:
            if self.transport is None and not cancelled.is_set():
                self._wiki_blocked_until = time.monotonic() + 60.0
            raise
        if download_unavailable:
            raise ValueError('Image download failed')
        return None

    def _lookup_baike(self, region, names, cancelled):
        attempts = 0
        with httpx.Client(timeout=httpx.Timeout(3.5, connect=2.0), trust_env=False, follow_redirects=True) as direct:
            for query in names[:4]:
                probes = [f'{region}{query}', query] if region not in _name(query) else [query]
                for probe in probes:
                    if cancelled.is_set() or attempts >= 5:
                        return None
                    attempts += 1
                    try:
                        res = direct.get('https://baike.baidu.com/api/openapi/BaikeLemmaCardApi', params={
                            'scope': 103, 'format': 'json', 'appid': 379020, 'bk_key': probe, 'bk_length': 250,
                        })
                        if res.status_code == 429 or res.status_code >= 500:
                            raise httpx.RequestError('Photo source unavailable')
                        if res.status_code != 200:
                            continue
                        data = res.json()
                        if not _baike_matches_region(data, region) or not _matches_search_title(data.get('title'), region, [query]):
                            continue
                        img_url = (data.get('image') or '').strip()
                        if img_url.startswith('http://'):
                            img_url = 'https://' + img_url[len('http://'):]
                        if not img_url.startswith('https://'):
                            continue
                        if 'bkimg.cdn.bcebos.com/' in img_url:
                            img_url = img_url.split('?', 1)[0] + '?x-bce-process=image/resize,w_1800,limit_1/format,f_jpg/quality,q_92'
                        if cancelled.is_set(): return None
                        img_res = direct.get(img_url)
                        if img_res.status_code != 200:
                            continue
                        jpg = _validated_jpeg_bytes(img_res.content)
                        if not jpg:
                            continue
                    except (ValueError, KeyError, TypeError, Image.DecompressionBombError):
                        continue
                    raw_url = (data.get('url') or '').strip()
                    if raw_url.startswith('http://'):
                        raw_url = 'https://' + raw_url[len('http://'):]
                    source_url = raw_url if re.match(r'^https://baike\.baidu\.com/(?:item|subview|view)/', raw_url, re.I) else f'https://baike.baidu.com/item/{quote(query)}'
                    return ({
                        'status': 'AVAILABLE', 'sourceUrl': source_url, 'label': data.get('title') or query,
                        'author': '百度百科', 'license': '公开词条图', 'licenseUrl': 'https://baike.baidu.com/',
                    }, jpg)
        return None

    def _lookup_amap(self, region, names, cancelled):
        amap_key = _amap_webservice_key()
        if not amap_key:
            return None
        with httpx.Client(timeout=httpx.Timeout(3.5, connect=2.0), trust_env=False, follow_redirects=True) as direct:
            branch = re.fullmatch(r'(.{2,})[（(](.{2,}?)店[）)]', names[0])
            queries = names[:5]
            if branch:
                queries = [names[0], branch[1]]
            for query in queries:
                if cancelled.is_set(): return None
                try:
                    res = direct.get('https://restapi.amap.com/v5/place/text', params={
                        'key': amap_key, 'keywords': query, 'region': region,
                        'city_limit': 'true', 'page_size': 5, 'show_fields': 'photos',
                    })
                    if res.status_code == 429 or res.status_code >= 500:
                        raise httpx.RequestError('Photo source unavailable')
                    if res.status_code != 200:
                        continue
                    data = res.json()
                    if str(data.get('status', '1')) != '1':
                        raise httpx.RequestError('Amap lookup unavailable')
                    pois = data.get('pois') or []
                except (ValueError, KeyError, TypeError):
                    continue
                for poi in pois:
                    if branch:
                        # The broad keyword is only for discovery. Verify branch and city.
                        if not isinstance(poi, dict) or region not in _name(poi.get('cityname')):
                            continue
                        if _name(branch[1]) not in _name(poi.get('name')):
                            continue
                        if _name(branch[2]) not in _name(poi.get('name')) + _name(poi.get('address')):
                            continue
                    if not _amap_poi_matches(poi, query, region):
                        continue
                    best_choice = None
                    raw_photos = list(poi.get('photos') or [])
                    raw_photos.sort(key=lambda ph: 0 if 'aos-comment.amap.com' in str(ph.get('url') or '') else 1)
                    for photo in raw_photos[:5]:
                        # Stop once a sufficiently large landscape is available.
                        if best_choice and best_choice[2]:
                            break
                        raw_url = (photo.get('url') or '').strip()
                        if not _trusted_amap_image_url(raw_url):
                            continue
                        urls = ['https://' + raw_url[len('http://'):], raw_url] if raw_url.startswith('http://') else [raw_url]
                        for img_url in urls:
                            if cancelled.is_set(): return None
                            try:
                                img_res = direct.get(img_url)
                                if img_res.status_code != 200 or not _trusted_amap_image_url(str(img_res.url)):
                                    continue
                                jpg = _validated_jpeg_bytes(img_res.content)
                                if not jpg:
                                    continue
                                score, is_hd_pano = _photo_quality_score(jpg)
                                with Image.open(io.BytesIO(jpg)) as im:
                                    w, h = im.size
                                ratio = w / max(1, h)
                                if best_choice is None or score > best_choice[0]:
                                    best_choice = (score, jpg, is_hd_pano or (w >= 900 and 1.25 <= ratio <= 2.4))
                                break
                            except (httpx.HTTPError, OSError, ValueError, Image.DecompressionBombError):
                                continue
                    if best_choice is not None:
                        poi_name = (poi.get('name') or query).strip()
                        poi_id = (poi.get('id') or '').strip()
                        source_url = f'https://ditu.amap.com/detail/{quote(poi_id)}' if re.fullmatch(r'[A-Za-z0-9_-]{4,40}', poi_id) else f'https://ditu.amap.com/search?query={quote(poi_name)}'
                        return ({
                            'status': 'AVAILABLE', 'sourceUrl': source_url, 'label': poi_name,
                            'author': '高德地图', 'license': '热门实景图', 'licenseUrl': 'https://www.amap.com/',
                        }, best_choice[1])
        return None

    @contextmanager
    def _opener(self):
        yield build_opener(_NoRedirect())

    @contextmanager
    def _stream(self,client,url,limit):
        if self.transport:
            with client.stream('GET',url) as response:
                response.raise_for_status()
                yield response.headers, response.iter_bytes()
        else:
            with client.open(Request(url,headers=HEADERS),timeout=2) as response:
                yield response.headers, iter(lambda: response.read(min(limit+1,65536)), b'')

    def _fetch(self,client,url,limit,content_type):
        data=bytearray()
        with self._stream(client,url,limit) as (headers,chunks):
            if headers.get('content-type','').split(';')[0].strip().lower()!=content_type:
                return None
            for chunk in chunks:
                data.extend(chunk)
                if len(data)>limit:
                    return None
        return bytes(data)

    def _get_json(self,client,url,params):
        data=self._fetch(client,url+'?'+urlencode(params),512*1024,'application/json')
        if not data:
            raise ValueError('Invalid Wikimedia response')
        return json.loads(data)

    def _download(self,client,url):
        data=self._fetch(client,url,MAX_BYTES,'image/jpeg')
        if not data:
            return None
        with Image.open(io.BytesIO(data)) as image:
            if image.format!='JPEG' or image.width<280 or image.height<180 or image.width*image.height>8_000_000:
                return None
            image.verify()
        return data


def install_place_photo_api(app,current_user,checked_trip,db_dependency,limiter,service):
    @app.get('/api/trips/{trip_id}/stops/{stop_id}/photo',include_in_schema=False)
    def lookup(trip_id:str,stop_id:str,recheck:bool=False,failedImageId:str|None=Query(None,pattern=r'^[0-9a-f]{64}$'),user=Depends(current_user),db=Depends(db_dependency)):
        _,trip=checked_trip(db,trip_id,user)
        _,stop=find_stop(trip,stop_id)
        cached=service.cached(trip['city'],stop,recheck=recheck,failed_image_id=failedImageId)
        if cached is None and not limiter.allowed((user.id,'place-photo'),30):
            fail(429,'地点照片查询较频繁，请稍后重试。','PLACE_PHOTO_RATE_LIMITED')
        db.rollback()
        value=cached if cached is not None else service.lookup(trip['city'],stop,recheck=recheck,failed_image_id=failedImageId)
        if value.get('status')=='AVAILABLE':
            value=photo_with_url(value,trip_id,stop)
        return {'data':value}

    @app.get('/api/trips/{trip_id}/stops/{stop_id}/photo/{image_id}',include_in_schema=False)
    def image(trip_id:str,stop_id:str,image_id:str,request:APIRequest,user=Depends(current_user),db=Depends(db_dependency)):
        _,trip=checked_trip(db,trip_id,user)
        _,stop=find_stop(trip,stop_id)
        path=service.image(trip['city'],stop,image_id)
        if not path:
            fail(404,'照片不存在')
        headers = {'Cache-Control': 'private, max-age=604800, immutable', 'Vary': 'Cookie', 'ETag': f'"{image_id}"'}
        validators = request.headers.get('If-None-Match', '').split(',')
        if any(tag.strip().removeprefix('W/') in (headers['ETag'], '*') for tag in validators):
            return Response(status_code=304, headers=headers)
        return FileResponse(path,media_type='image/jpeg',headers=headers)


def photo_with_url(value, trip_id, stop):
    path = f'/api/trips/{quote(trip_id, safe="")}/stops/{quote(stop["id"], safe="")}/photo/{value["imageId"]}'
    photo = {**value, 'src': path}
    if _meal_area(stop):
        photo['caption'] = '附近实景'
    return photo
