"""Name-based AMAP travel estimates, independent of AI and formal trip writes."""
from copy import deepcopy
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
from threading import RLock
import time
from uuid import uuid4

import httpx

from . import providers
from .database import utcnow

_UPSTREAM_LOCK=RLock()
_LAST_REQUEST=0.0


class _SpacedTransport(httpx.BaseTransport):
    """Keep sequential POI and route lookups inside the observed free-tier QPS."""
    def __init__(self):self.inner=httpx.HTTPTransport()
    def handle_request(self,request):
        global _LAST_REQUEST
        with _UPSTREAM_LOCK:
            pause=.15-(time.monotonic()-_LAST_REQUEST)
            if pause>0:time.sleep(pause)
            _LAST_REQUEST=time.monotonic()
        return self.inner.handle_request(request)
    def close(self):self.inner.close()


class TravelTimes:
    def __init__(self, cache_dir, transport=None):
        self.directory=Path(cache_dir)
        self.directory.mkdir(parents=True,exist_ok=True)
        self.transport=transport
        self.lock=RLock()

    def _cached(self, key, ttl, produce, refresh=False):
        digest=sha256(json.dumps(key,ensure_ascii=False,sort_keys=True).encode()).hexdigest()
        path=self.directory/(digest+'.json')
        with self.lock:
            if not refresh:
                try:
                    value=json.loads(path.read_text(encoding='utf-8'))
                    lifetime=ttl if value['value'] else 120
                    if 0<=time.time()-value['savedAt']<lifetime:return deepcopy(value['value'])
                except (OSError,ValueError,KeyError,TypeError):pass
            result=produce()
            temporary=path.with_suffix('.'+uuid4().hex+'.tmp')
            try:
                temporary.write_text(json.dumps({'savedAt':time.time(),'value':result},ensure_ascii=False),encoding='utf-8')
                temporary.replace(path)
            except OSError:pass
            finally:temporary.unlink(missing_ok=True)
            return deepcopy(result)

    @staticmethod
    def _point(place):
        lon,lat=place.get('lon'),place.get('lat')
        return (type(lon) in (int,float) and type(lat) in (int,float)
                and math.isfinite(lon) and math.isfinite(lat) and -180<=lon<=180 and -90<=lat<=90
                and place.get('coordSystem') in ('GCJ02','WGS84'))

    def _resolve(self, trip, stop):
        place=stop.get('place') or {}
        if trip.get('dataMode')!='DEMO' and stop.get('sourceType')!='MOCK' and self._point(place):
            return deepcopy(place),'SAVED_COORDINATES'
        city=trip.get('city') or trip.get('adcode')
        name=place.get('name') or stop.get('title')
        if not city or not name:return None,'UNKNOWN'
        def lookup():
            queries=list(dict.fromkeys([name,re.split(r'[·・]',name)[0].strip()]))
            def normalize(value):
                value=re.sub(r'[\s（）()·・《》]','',str(value))
                value=value.removeprefix(str(city).removesuffix('市')).replace('馆区','馆')
                return re.sub(r'(?:风景名胜区|景区|山水实景演出|实景演出|演出)$','',value)
            try:
                with httpx.Client(timeout=4,trust_env=False,transport=self.transport or _SpacedTransport(),follow_redirects=False) as client:
                    for query in queries:
                        response=client.get('https://restapi.amap.com/v3/place/text',params={
                            'key':os.environ.get('AMAP_WEBSERVICE_KEY'),'keywords':query,'city':city,
                            'citylimit':'true','offset':10,'page':1,'extensions':'base'})
                        response.raise_for_status();data=response.json()
                        if data.get('status')!='1':return None
                        matches={}
                        for poi in data.get('pois',[]):
                            if normalize(poi.get('name'))!=normalize(query):continue
                            try:
                                lon,lat=map(float,poi['location'].split(','))
                                candidate={'lon':lon,'lat':lat,'coordSystem':'GCJ02','name':poi['name']}
                                address=poi.get('address')
                                if isinstance(address,str) and address.strip():
                                    candidate['address']=address.strip()
                                if self._point(candidate):matches[(lon,lat)]=candidate
                            except (ValueError,TypeError,KeyError,AttributeError):continue
                        if len(matches)==1:return next(iter(matches.values()))
            except (httpx.HTTPError,ValueError,TypeError,KeyError,AttributeError):pass
            return None
        found=self._cached(['place-v2',trip['id'],city,name],7*86400,lookup)
        return found,'NAME_MATCH' if found else 'UNKNOWN'

    def resolve_stop(self, trip, stop):
        if not os.environ.get('AMAP_WEBSERVICE_KEY'):
            return None,'UNKNOWN'
        return self._resolve(trip, stop)

    def for_day(self, trip, day, refresh=False):
        stops=sorted((s for s in day.get('stops',[]) if s.get('status')!='SKIPPED'),key=lambda s:s.get('order',0))
        if len(stops)>11:raise ValueError('一天最多支持查询10段交通，请减少地点。')
        existing={(leg['fromStopId'],leg['toStopId']):leg for leg in day.get('legs',[])}
        modes=trip.get('preferences',{}).get('travelModes') or ['WALK']
        allowed=[mode for mode in modes if mode in ('WALK','TRANSIT','DRIVE')] or ['WALK']
        resolved={};legs=[]
        for left,right in zip(stops,stops[1:]):
            prior=existing.get((left['id'],right['id'])) or {}
            mode=prior.get('mode') if prior.get('mode') in allowed else allowed[0]
            if not refresh and prior.get('mode')==mode and providers.reusable_route(prior):
                legs.append(deepcopy(prior));continue
            unknown={'id':prior.get('id') or f'route-{left["id"]}-{right["id"]}',
                     'fromStopId':left['id'],'toStopId':right['id'],'mode':mode,'durationMinutes':None,
                     'distanceMeters':None,'walkingMeters':None,'estimatedCostCents':None,
                     'sourceType':'UNKNOWN','provider':None,'fetchedAt':utcnow(),'bufferMinutes':30}
            if not os.environ.get('AMAP_WEBSERVICE_KEY'):
                legs.append(unknown);continue
            for stop in (left,right):
                if stop['id'] not in resolved:resolved[stop['id']]=self._resolve(trip,stop)
            a,source_a=resolved[left['id']];b,source_b=resolved[right['id']]
            if not a or not b:
                legs.append(unknown);continue
            def query():
                result=providers.query_route({**left,'place':a},{**right,'place':b},mode,
                                             trip.get('adcode') or trip.get('city'),transport=self.transport or _SpacedTransport())
                if result['durationMinutes'] is None:return None
                return {k:v for k,v in result.items() if k not in ('id','fromStopId','toStopId')}
            route=self._cached(['route-v1',trip['id'],trip.get('city'),day.get('date'),mode,a,b],6*3600,query,refresh=refresh)
            if not route:
                legs.append(unknown);continue
            legs.append({**unknown,**route,'bufferMinutes':10,'endpointSource':
                         'NAME_MATCH' if 'NAME_MATCH' in (source_a,source_b) else 'SAVED_COORDINATES',
                         'originName':a.get('name') or left['title'],'destinationName':b.get('name') or right['title'],
                         'notice':'高德查询时刻路线预估；含该方案步行、乘车及换乘，不保证未来路况。'})
        return legs
