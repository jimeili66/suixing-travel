"""Look up a matching public place article and cache its licensed Commons photo."""
import io
import json
import re
import time
import unicodedata
from contextlib import contextmanager
from hashlib import sha256
from html import unescape
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

import httpx
from fastapi import Depends, Request as APIRequest
from fastapi.responses import FileResponse, Response
from PIL import Image

from .store import fail, find_stop

WIKI = 'https://zh.wikipedia.org/w/api.php'
COMMONS = 'https://commons.wikimedia.org/w/api.php'
APP_ID = 'SuixingTravel/1.0 (local trip planner; Wikimedia Commons photo lookup)'
HEADERS = {'User-Agent': APP_ID, 'Api-User-Agent': APP_ID}
MAX_BYTES = 3 * 1024 * 1024
GENERIC = re.compile(r'就近|一带|周边|尚未|待定|老字号茶楼|特色茶餐|午茶午餐|\bMOCK\b', re.I)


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


def _query_names(stop):
    if stop.get('kind') not in ('ATTRACTION', 'REST', 'MEAL', 'PERFORMANCE'):
        return []
    title = (stop.get('title') or '').strip()
    place = ((stop.get('place') or {}).get('name') or '').strip()
    if GENERIC.search(place or title):
        return []
    # When a saved title names a particular branch, do not fall back to its generic parent.
    branch = r'展区|馆区|分馆|分店|门店'
    names = [title] if re.search(branch, title) and (not re.search(branch, place) or _name(place) not in _name(title)) else [place, title]
    return list(dict.fromkeys(name for name in names if 2 <= len(name) <= 100 and '|' not in name and not GENERIC.search(name)))


def _trusted_image_url(value):
    try:
        url = urlsplit(value)
        return (url.scheme == 'https' and url.netloc in ('upload.wikimedia.org', 'thumb.wikimedia.org')
                and url.path.startswith('/wikipedia/commons/') and not url.fragment)
    except (ValueError, TypeError, AttributeError):
        return False


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class PlacePhotos:
    def __init__(self, root, transport=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.transport = transport

    def _key(self, city, stop):
        return sha256(json.dumps([_name(city).removesuffix('市'), _query_names(stop)], ensure_ascii=False).encode()).hexdigest()

    def cached(self, city, stop):
        key = self._key(city, stop)
        try:
            record = self.root / f'{key}.json'
            value = json.loads(record.read_text(encoding='utf-8'))
            age = time.time() - record.stat().st_mtime
            if value.get('status') == 'AVAILABLE' and self.image(city, stop, value['imageId']):
                return value
            if value.get('status') == 'NOT_FOUND' and age < 12 * 3600:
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
                stop['photo'] = photo_with_url(photo, trip['id'], stop['id'])
        return dashboard

    def image(self, city, stop, image_id):
        if not re.fullmatch(r'[0-9a-f]{64}', image_id):
            return None
        path = self.root / f'{self._key(city, stop)}-{image_id}.jpg'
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

    def lookup(self, city, stop):
        names = _query_names(stop)
        region = _name(city).removesuffix('市')
        if not names or len(region) < 2:
            return {'status': 'NOT_FOUND'}
        hit = self.cached(city, stop)
        if hit is not None:
            return hit
        try:
            with httpx.Client(transport=self.transport, headers=HEADERS, timeout=4.0, follow_redirects=False) if self.transport else self._opener() as client:
                payload=self._get_json(client,WIKI,{'action':'query','format':'json','formatversion':2,'redirects':1,
                    'variant':'zh-cn','prop':'pageimages|extracts|pageprops','ppprop':'disambiguation',
                    'piprop':'name','pilicense':'free','exintro':1,'explaintext':1,'exsentences':5,'titles':'|'.join(names)})
                if 'error' in payload:
                    raise ValueError('Wikipedia error')
                pages=payload.get('query',{}).get('pages',[])
                candidates=[p for p in pages if p.get('ns')==0 and p.get('pageimage') and 'disambiguation' not in p.get('pageprops',{})
                            and region in _name(f"{p.get('title','')} {p.get('extract','')}")]
                download_unavailable = False
                for page in candidates[:2]:
                    file_title='File:' + page['pageimage']
                    result=self._get_json(client,COMMONS,{'action':'query','format':'json','formatversion':2,'titles':file_title,'redirects':1,
                        'prop':'imageinfo','iiprop':'url|mime|extmetadata','iiurlwidth':960,'iiextmetadatafilter':'Artist|LicenseUrl'})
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
                            if not _trusted_image_url(url):
                                continue
                            try:
                                photo = self._download(client, url)
                            except (httpx.HTTPError, OSError, ValueError, Image.DecompressionBombError):
                                download_unavailable = True
                                continue
                            if photo:
                                source='https://commons.wikimedia.org/wiki/' + quote(entry['title'].replace(' ','_'),safe=':')
                                return self._save(city,stop,{'status':'AVAILABLE','sourceUrl':source,'label':page['title'],**credit},photo)
                return self._save(city,stop,{'status':'UNAVAILABLE' if download_unavailable else 'NOT_FOUND'})
        except (httpx.HTTPError, OSError, ValueError, AttributeError, IndexError, KeyError, TypeError, Image.DecompressionBombError):
            try:
                return self._save(city,stop,{'status':'UNAVAILABLE'})
            except OSError:
                return {'status':'UNAVAILABLE'}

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
            with client.open(Request(url,headers=HEADERS),timeout=5) as response:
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
    def lookup(trip_id:str,stop_id:str,user=Depends(current_user),db=Depends(db_dependency)):
        _,trip=checked_trip(db,trip_id,user)
        _,stop=find_stop(trip,stop_id)
        cached=service.cached(trip['city'],stop)
        if cached is None and not limiter.allowed((user.id,'place-photo'),30):
            fail(429,'地点照片查询较频繁，请稍后重试。','PLACE_PHOTO_RATE_LIMITED')
        db.rollback()
        value=cached if cached is not None else service.lookup(trip['city'],stop)
        if value.get('status')=='AVAILABLE':
            value=photo_with_url(value,trip_id,stop_id)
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


def photo_with_url(value, trip_id, stop_id):
    path = f'/api/trips/{quote(trip_id, safe="")}/stops/{quote(stop_id, safe="")}/photo/{value["imageId"]}'
    return {**value, 'src': path}
