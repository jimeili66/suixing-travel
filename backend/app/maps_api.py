"""Browser map configuration and an authenticated, fixed-target AMap proxy."""
from __future__ import annotations

import os
import re
from typing import Literal

import httpx
from fastapi import Depends, Request
from fastapi.responses import Response

from .database import ROOT
from .store import fail

MAP_KEYS = ('AMAP_JS_KEY', 'AMAP_SECURITY_JS_CODE', 'BAIDU_BROWSER_AK')
SAFE_KEY = re.compile(r'^[A-Za-z0-9._-]{8,256}$')
ALLOWED_PATHS = {
    'v3/log/init',
    'v3/geocode/geo', 'v3/geocode/regeo', 'v3/assistant/inputtips', 'v3/assistant/coordinate/convert',
    'v3/place/text', 'v3/place/around', 'v3/place/detail', 'v3/config/district',
    'v3/direction/walking', 'v3/direction/driving', 'v3/direction/transit/integrated',
    'v4/direction/bicycling', 'v4/map/styles',
    'v5/place/text', 'v5/place/around', 'v5/place/detail',
    'v5/direction/walking', 'v5/direction/driving', 'v5/direction/transit/integrated',
}


def map_settings():
    """Read only map names, hot-reload .env without printing or returning secrets."""
    file_values = {}
    try:
        for line in (ROOT / '.env').read_text(encoding='utf-8-sig').splitlines():
            key, separator, value = line.partition('=')
            if separator and key.strip() in MAP_KEYS:
                file_values[key.strip()] = value.strip().strip('"').strip("'")
    except (OSError, UnicodeError):
        pass
    values = {key: os.environ[key].strip() if key in os.environ else file_values.get(key, '') for key in MAP_KEYS}
    return {key: value if SAFE_KEY.fullmatch(value) else '' for key, value in values.items()}


def public_map_config(provider):
    values = map_settings()
    names = ('AMAP_JS_KEY', 'AMAP_SECURITY_JS_CODE') if provider == 'amap' else ('BAIDU_BROWSER_AK',)
    missing = [name for name in names if not values[name]]
    return {'provider': provider, 'available': not missing, 'missingFields': missing,
            'browserKey': values['AMAP_JS_KEY' if provider == 'amap' else 'BAIDU_BROWSER_AK'] or None,
            'securityProxyPath': '/_AMapService' if provider == 'amap' and not missing else None,
            'sdkVersion': '2.0' if provider == 'amap' else '4.0',
            'reason': '请在项目.env填写：' + '、'.join(missing) if missing else '已配置浏览器地图SDK；实际授权与配额以供应商返回为准。'}


def install_maps_api(app, current_user, limiter, proxy_transport=None):
    @app.get('/api/maps/config')
    def config(provider: Literal['amap', 'baidu'], user=Depends(current_user)):
        return {'data': public_map_config(provider)}

    @app.get('/_AMapService/{service_path:path}', include_in_schema=False)
    def amap_proxy(service_path: str, request: Request, user=Depends(current_user)):
        if service_path not in ALLOWED_PATHS:
            fail(404, '不支持此地图服务路径')
        values = map_settings()
        if not values['AMAP_JS_KEY'] or not values['AMAP_SECURITY_JS_CODE']:
            fail(503, '请先配置高德JS Key与安全密钥')
        if not limiter.allowed((user.id, 'map-sdk'), 180):
            fail(429, '地图查询频繁，请稍后再试')
        parameters = dict(request.query_params)
        if any(k.lower() in {'url', 'host', 'target', 'proxy', 'redirect', 'jscode', 'securityjscode'} for k in parameters):
            fail(422, '地图代理不接受自定义目标或安全密钥')
        if parameters.get('key') and parameters['key'] != values['AMAP_JS_KEY']:
            fail(422, '浏览器地图Key已经变化，请刷新页面后重试')
        callback = parameters.get('callback')
        if callback and (len(callback) > 160 or not re.fullmatch(r'[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*', callback)):
            fail(422, '地图回调名称无效')
        if len(str(request.url.query)) > 16000:
            fail(422, '地图请求参数过长')
        parameters.update(key=values['AMAP_JS_KEY'], jscode=values['AMAP_SECURITY_JS_CODE'])
        origin = 'https://webapi.amap.com/' if service_path == 'v4/map/styles' else 'https://restapi.amap.com/'
        try:
            with httpx.Client(timeout=8, follow_redirects=False, trust_env=False, transport=proxy_transport) as client:
                with client.stream('GET', origin + service_path, params=parameters,
                                   headers={'Referer': str(request.base_url)}) as upstream:
                    if upstream.status_code != 200:
                        fail(502, '地图服务暂不可用，请检查Key授权或稍后重试')
                    chunks, length = [], 0
                    for chunk in upstream.iter_bytes():
                        length += len(chunk)
                        if length > 2 * 1024 * 1024:
                            fail(502, '地图服务响应过大，请减少查询范围')
                        chunks.append(chunk)
                    body = b''.join(chunks).replace(values['AMAP_SECURITY_JS_CODE'].encode(), b'[redacted]')
                    media_type = upstream.headers.get('content-type', 'application/json').split(';', 1)[0]
                    if (service_path=='v3/log/init' and callback and media_type=='application/octet-stream'
                            and body.lstrip().startswith(callback.encode()+b'(') and body.rstrip().endswith((b')',b');'))):
                        media_type='application/javascript'
                    if media_type not in ('application/json', 'application/javascript', 'text/javascript', 'text/plain'):
                        fail(502, '地图服务返回了无法识别的内容')
                    # AMap labels JSONP bodies application/json. The browser SDK
                    # loads them as scripts; keep nosniff and send the correct MIME.
                    if callback:
                        media_type='application/javascript'
            return Response(body, media_type=media_type, headers={'Cache-Control': 'no-store'})
        except httpx.HTTPError:
            fail(502, '无法连接地图服务，请检查网络并稍后重试')
