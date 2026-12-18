"""Daily peak precipitation probability near the first geolocated stop."""
from datetime import date
from functools import lru_cache
from time import time

import httpx


@lru_cache(maxsize=256)
def _forecast(lat, lon, half_hour):
    response = httpx.get('https://api.open-meteo.com/v1/forecast', params={
        'latitude': lat, 'longitude': lon, 'daily': 'precipitation_probability_max',
        'timezone': 'Asia/Shanghai', 'forecast_days': 7,
    }, timeout=6, trust_env=False)
    response.raise_for_status()
    data = response.json()
    if data['daily_units']['precipitation_probability_max'] != '%':
        return {}
    daily = data['daily']
    return {day: p for day, p in zip(daily['time'], daily['precipitation_probability_max'])
            if type(p) in (int, float) and 0 <= p <= 100}


def rain_for_day(day, today):
    if not 0 <= (date.fromisoformat(day['date']) - today).days < 7:
        return None
    for stop in day['stops']:
        place = stop.get('place') or {}
        lat, lon = place.get('lat'), place.get('lon')
        if not all(type(n) in (float, int) for n in (lat, lon)):
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        try:
            return _forecast(round(lat, 1), round(lon, 1), int(time() // 1800)).get(day['date'])
        except (httpx.HTTPError, ValueError, TypeError, KeyError):
            return None
    return None

@lru_cache(maxsize=256)
def district_center(city):
    from .weather_web import _amap_webservice_key
    key = _amap_webservice_key()
    if not key:
        return None
    try:
        response = httpx.get('https://restapi.amap.com/v3/config/district',
                             params={'keywords': city, 'key': key, 'subdistrict': 0},
                             timeout=4, trust_env=False)
        response.raise_for_status()
        for district in response.json()['districts']:
            name = district['name']
            if name not in {city, city+'省', city+'市', city+'特别行政区', city+'自治区'}:
                continue
            lon, lat = map(float, district['center'].split(','))
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                return {'lat': lat, 'lon': lon}, name
    except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
        return None


def trip_rain(day, today, city):
    scope = '首个定位点附近'
    if not any(all(isinstance((s.get('place') or {}).get(k), (float, int)) for k in ('lat','lon'))
               for s in day['stops']):
        center = district_center(city)
        if not center:
            return {'date': day['date'], 'probability': None}
        place, name = center
        scope = name + '行政中心附近'
        day = {**day, 'stops': [{'place': place}]}
    return {'date': day['date'], 'probability': rain_for_day(day, today), 'scope': scope}
