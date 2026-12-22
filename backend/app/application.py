from __future__ import annotations

import asyncio
import copy
import hmac
import logging
import os
import secrets
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError, OperationalError

from . import providers, schemas, deepseek, itinerary, assistant
from .database import ROOT, LoginSession, User, Trip, Member, Simulation, ChangeEvent, Revision, TicketAsset, ident, make_database, migrate, revision_view, utcnow
from .planner import build_dashboard, effective_now, parse_change, simulate, validate_trip, validate_restoration
from .security import Limiter, hash_password, hash_token, new_session, valid_expiry, verify_password
from .seed import demo_trip
from .store import access, fail, find_stop, new_trip, read_scoped, save_trip, set_trip_deleted
from .maps_api import install_maps_api
from .travel_times import TravelTimes
from .reschedule import future_copy
from .weather_web import WeatherSearch
from .hero_images import HeroImageSearch, install_hero_api
from .place_introductions import PlaceIntroductionSearch, install_introduction_api
from .place_photos import PlacePhotos, install_place_photo_api
from .time_preview import install_time_preview_api
from .saved_ai import SavedAI
from .trip_export import export_trip_ics

SHANGHAI = timezone(timedelta(hours=8))
DEFAULT_PREFS = {'maxWalkMeters': 12000, 'budgetCents': None, 'pace': 'NORMAL', 'travelModes': ['WALK', 'TRANSIT', 'DRIVE'], 'restMinutes': 15, 'arrivalBufferMinutes': 20}


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def load_environment():
    env_file = ROOT / '.env'
    if env_file.exists():
        allowed = {'APP_ENV', 'DEMO_ENABLED', 'DATABASE_URL', 'UPLOAD_DIR', 'ALLOWED_ORIGINS', 'AMAP_WEBSERVICE_KEY', 'COOKIE_SECURE', 'LLM_API_KEY', 'LLM_ENDPOINT', 'LLM_MODEL', 'ADMIN_USER_IDS'}
        for line in env_file.read_text(encoding='utf-8-sig').splitlines():
            key, separator, value = line.partition('=')
            if separator and key.strip() in allowed:
                os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def create_app(database_url=None, demo_enabled=None, data_dir=None, uploads_dir=None, allowed_origins=None, map_proxy_transport=None, deepseek_transport=None, weather_transport=None, amap_weather_transport=None, hero_transport=None, introduction_transport=None, route_transport=None, ai_total_timeout=None):
    load_environment()
    ai_budget = deepseek.TOTAL_GENERATION_TIMEOUT_SECONDS if ai_total_timeout is None else max(0.05, float(ai_total_timeout))
    production = os.environ.get('APP_ENV', 'development') == 'production'
    demo_enabled = (os.environ.get('DEMO_ENABLED', 'false' if production else 'true').lower() == 'true') if demo_enabled is None else demo_enabled
    if production and demo_enabled:
        raise RuntimeError('生产环境不能启用演示登录')
    data_dir = Path(data_dir or ROOT / 'data').resolve()
    uploads_dir = Path(uploads_dir or os.environ.get('UPLOAD_DIR', str(ROOT / 'uploads'))).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    uploads_dir.mkdir(parents=True, exist_ok=True)
    database_url = database_url or os.environ.get('DATABASE_URL', 'sqlite:///' + str(data_dir / 'travel.sqlite3'))
    engine, session_factory = make_database(database_url)
    origins = allowed_origins or os.environ.get('ALLOWED_ORIGINS', 'http://127.0.0.1:8001,http://127.0.0.1:8000,http://127.0.0.1:8765').split(',')
    admin_ids = {value.strip() for value in os.environ.get('ADMIN_USER_IDS', '').split(',') if value.strip()}
    limiter = Limiter()
    weather_search = WeatherSearch(transport=weather_transport if weather_transport is not None else deepseek_transport,cache_dir=data_dir/'weather-search',amap_transport=amap_weather_transport)
    saved_ai = SavedAI(data_dir/'saved-ai')
    travel_times = TravelTimes(data_dir/'travel-times',transport=route_transport)
    hero_images = HeroImageSearch(data_dir / 'hero-images', transport=hero_transport)
    place_introductions = PlaceIntroductionSearch(data_dir / 'place-introductions', transport=introduction_transport)
    place_photos = PlacePhotos(data_dir / 'place-photos')

    @asynccontextmanager
    async def lifespan(application):
        migrate(engine)
        yield
        engine.dispose()

    app = FastAPI(title='随行智旅 API', version='1.0.0', lifespan=lifespan,
                  description='真实保存、规则推演、显式采纳。演示数据独立标记，未配置的外部事实返回未知。')
    app.state.db, app.state.engine = session_factory, engine
    app.state.weather_search = weather_search
    app.state.saved_ai = saved_ai
    app.state.travel_times = travel_times
    app.state.hero_images = hero_images
    app.state.place_introductions = place_introductions
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True,
                       allow_methods=['GET', 'POST', 'PATCH', 'DELETE'], allow_headers=['Content-Type', 'X-CSRF-Token'])

    def error_response(status, code, message, fields=None, request_id=None):
        return JSONResponse(status_code=status, content={'error': {'code': str(code), 'message': message,
                            'fieldErrors': fields or {}, 'requestId': request_id or ident()}})

    @app.exception_handler(HTTPException)
    async def http_error(request, exception):
        detail = exception.detail if isinstance(exception.detail, dict) else {'message': str(exception.detail)}
        return error_response(exception.status_code, detail.get('code', exception.status_code), detail.get('message', '请求失败'))

    @app.exception_handler(RequestValidationError)
    async def request_error(request, exception):
        fields = {'.'.join(str(p) for p in e['loc'][1:]): e['msg'] for e in exception.errors()}
        return error_response(422, 'VALIDATION_ERROR', '请检查填写内容', fields)

    @app.exception_handler(ValueError)
    async def value_error(request, exception):
        return error_response(422, 'INVALID_INPUT', str(exception))

    @app.exception_handler(IntegrityError)
    async def integrity_error(request, exception):
        return error_response(409, 'DATA_CONFLICT', '数据已存在或版本冲突，请刷新后重试')

    @app.exception_handler(OperationalError)
    async def database_error(request, exception):
        return error_response(409, 'DATABASE_BUSY', '数据正在更新，请稍后刷新重试')

    @app.exception_handler(Exception)
    async def unexpected_error(request, exception):
        request_id = ident()
        logging.getLogger('suixing').exception('Internal error %s', request_id)
        return error_response(500, 'INTERNAL_ERROR', '服务暂时发生错误，请稍后重试', request_id=request_id)

    class ProtectRequestsMiddleware:
        def __init__(self, asgi_app):
            self.asgi_app = asgi_app

        async def __call__(self, scope, receive, send):
            if scope['type'] != 'http':
                await self.asgi_app(scope, receive, send)
                return
            request = Request(scope)
            path = request.url.path
            if path.startswith('/api/') and request.method in ('POST', 'PATCH', 'DELETE', 'PUT'):
                origin = request.headers.get('origin')
                if origin and origin not in origins:
                    await error_response(403, 'ORIGIN_DENIED', '请求来源不被允许')(scope, receive, send)
                    return
                key = (request.client.host if request.client else 'unknown', 'auth' if path.startswith('/api/auth/') else 'write')
                if not limiter.allowed(key, 60 if key[1] == 'auth' else 150):
                    await error_response(429, 'RATE_LIMITED', '操作频繁，请稍后重试')(scope, receive, send)
                    return
                if path not in ('/api/auth/register', '/api/auth/login', '/api/auth/demo'):
                    token = request.cookies.get('suixing_session')
                    with session_factory() as db:
                        session = db.get(LoginSession, hash_token(token)) if token else None
                        if not session or not valid_expiry(session.expires_at):
                            await error_response(401, 'UNAUTHENTICATED', '请先登录')(scope, receive, send)
                            return
                        if not hmac.compare_digest(request.headers.get('x-csrf-token', ''), session.csrf):
                            await error_response(403, 'CSRF_FAILED', '登录校验已变化，请刷新页面后重试')(scope, receive, send)
                            return

            async def send_with_headers(message):
                if message['type'] == 'http.response.start':
                    headers = MutableHeaders(scope=message)
                    headers['X-Content-Type-Options'] = 'nosniff'
                    headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
                    if path.startswith('/api/'):
                        headers.setdefault('Cache-Control', 'no-store')
                await send(message)

            await self.asgi_app(scope, receive, send_with_headers)

    app.add_middleware(ProtectRequestsMiddleware)

    def db_dependency():
        with session_factory() as db:
            yield db

    def current_user(request: Request, db=Depends(db_dependency)):
        token = request.cookies.get('suixing_session')
        session = db.get(LoginSession, hash_token(token)) if token else None
        if not session or not valid_expiry(session.expires_at):
            fail(401, '请先登录', 'UNAUTHENTICATED')
        user = db.get(User, session.user_id)
        if not user:
            fail(401, '登录已失效')
        request.state.login_session = session
        return user

    def ok(value):
        return {'data': value}

    def is_admin(user):
        return user.id in admin_ids and not user.username.startswith('demo_')

    def user_view(user, session):
        return {'id': user.id, 'username': user.username, 'displayName': user.display_name,
                'csrfToken': session.csrf, 'isAdmin': is_admin(user)}

    def login_response(db, user, request):
        old_token = request.cookies.get('suixing_session')
        if old_token:
            db.execute(delete(LoginSession).where(LoginSession.token_hash == hash_token(old_token)))
        token, session = new_session(user.id)
        db.add(session)
        db.commit()
        response = JSONResponse(ok(user_view(user, session)))
        response.set_cookie('suixing_session', token, max_age=604800, httponly=True,
                            secure=production or os.environ.get('COOKIE_SECURE') == 'true', samesite='lax', path='/')
        return response

    def checked_trip(db, trip_id, user, expected=None, roles=None):
        row, role = access(db, trip_id, user, roles)
        if expected is not None and row.version != expected:
            fail(409, '行程版本已经变化，请刷新后重试', 'VERSION_CONFLICT')
        return row, read_scoped(db, row, role)

    def weather_target_date(selected_date):
        today = weather_search.clock().astimezone(SHANGHAI).date()
        try:
            delta = (date.fromisoformat(selected_date) - today).days
        except ValueError:
            return None
        return selected_date if 0 <= delta <= 3 else None

    def trip_conditions(value, selected_date):
        current = (weather_search.cached(value['city'], target_date=selected_date)
                   or weather_search.cached(value['city'], target_date=selected_date, forecast_only=True)
                   or weather_search.cached(value['city']))
        result = ({'weather': current, 'crowd': {'value': None, 'sourceType': 'UNKNOWN', 'status': 'UNAVAILABLE'}, 'warnings': []}
                  if current else providers.conditions(value, selected_date))
        if current:
            current['appliesToItineraryDate'] = current['date'] == selected_date
            result['weather'] = current
            result['warnings'] = [warning for warning in result['warnings'] if warning['code'] not in ('DEMO_DATA', 'WEATHER_UNAVAILABLE', 'WEATHER_DATE_UNSUPPORTED')]
            if not current['appliesToItineraryDate']:
                result['warnings'].append({'code': 'WEATHER_DIFFERENT_DATE', 'message': f'天气对应实际今天{current["date"]}，所选行程日期为{selected_date}，不可当作行程当日实况。'})
        elif deepseek.capability()['available'] and result['weather']['sourceType'] != 'PROVIDER':
            result['weather'] = {'temperatureC': None, 'description': None, 'rainProbability': None, 'sourceType': 'UNKNOWN', 'status': 'UNAVAILABLE', 'queryState': 'NOT_QUERIED', 'fetchedAt': None, 'reportedAt': None}
            result['warnings'] = [{'code': 'WEATHER_NOT_QUERIED', 'message': '点击查询实时天气或AI攻略，获取最新天气资料。'}]
        return result

    def commit_change(db, row, doc, expected, user, reason, changes=None):
        result, revision = save_trip(db, row, doc, expected, user, reason, changes)
        db.commit()
        result['role'] = 'OWNER' if row.owner_id == user.id else 'EDITOR'
        return result

    from .database import TripOrganizer
    from sqlalchemy import update

    @app.get('/api/trips/{trip_id}/organizer')
    def get_organizer(trip_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        access(db, trip_id, user)
        row = db.get(TripOrganizer, trip_id)
        return ok(dict(row.data, version=row.version) if row else schemas.Organizer().model_dump())

    @app.post('/api/trips/{trip_id}/organizer')
    def save_organizer(trip_id: str, body: schemas.Organizer, user=Depends(current_user), db=Depends(db_dependency)):
        trip, _ = access(db, trip_id, user, ['OWNER', 'EDITOR'])
        if trip.data.get('status') == 'ARCHIVED':
            fail(422, '已归档行程只能查看')
        data = body.model_dump(mode='json', exclude={'version'})
        version = body.version + 1
        conflict = '记录已更新，请重新打开后再编辑'
        if body.version:
            result = db.execute(update(TripOrganizer).where(
                TripOrganizer.trip_id == trip_id, TripOrganizer.version == body.version
            ).values(data=data, version=version))
            if result.rowcount != 1:
                fail(409, conflict)
        else:
            db.add(TripOrganizer(trip_id=trip_id, version=version, data=data))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            fail(409, conflict)
        return ok(dict(data, version=version))

    @app.get('/api/health')
    def health():
        return ok({'status': 'ok'})

    @app.get('/api/capabilities')
    def get_capabilities():
        return ok({**providers.capabilities(demo_enabled), 'localRoutes': itinerary.local_route_days()})

    @app.post('/api/auth/register')
    def register(body: schemas.Registration, request: Request, db=Depends(db_dependency)):
        username = body.username.lower()
        if username.startswith('demo_'):
            fail(422, '该账号前缀保留给演示环境')
        if db.scalar(select(User).where(User.username == username)):
            fail(409, '用户名已存在')
        user = User(username=username, display_name=body.displayName.strip(), password_hash=hash_password(body.password), preferences=copy.deepcopy(DEFAULT_PREFS))
        db.add(user)
        db.flush()
        return login_response(db, user, request)

    @app.post('/api/auth/login')
    def login(body: schemas.Credentials, request: Request, db=Depends(db_dependency)):
        user = db.scalar(select(User).where(User.username == body.username.lower()))
        if not user or not verify_password(body.password, user.password_hash):
            fail(401, '用户名或密码不正确')
        return login_response(db, user, request)

    @app.post('/api/auth/demo')
    def demo_login(body: schemas.DemoLogin, request: Request, db=Depends(db_dependency)):
        if not demo_enabled:
            fail(404, '演示模式未启用')
        principal = request.cookies.get('suixing_demo_id')
        if not principal or len(principal) < 30 or len(principal) > 100:
            principal = secrets.token_urlsafe(32)
        username = f'demo_{body.persona}_{hash_token(principal)[:24]}'
        user = db.scalar(select(User).where(User.username == username))
        if not user:
            user = User(username=username, display_name='李明' if body.persona == 'owner' else '另一位游客',
                        password_hash=hash_password(ident() + ident()), preferences=copy.deepcopy(DEFAULT_PREFS))
            db.add(user)
            db.flush()
        if not db.scalar(select(Trip).where(Trip.owner_id == user.id, Trip.data['dataMode'].as_string() == 'DEMO')):
            value = demo_trip(user.display_name)
            value['id'] = ident()
            new_trip(db, user, value, '建立虚构演示行程')
        response = login_response(db, user, request)
        response.set_cookie('suixing_demo_id', principal, max_age=2592000, httponly=True,
                            secure=production, samesite='lax', path='/')
        return response

    @app.get('/api/auth/me')
    def me(request: Request, user=Depends(current_user)):
        return ok(user_view(user, request.state.login_session))

    @app.post('/api/auth/logout')
    def logout(request: Request, user=Depends(current_user), db=Depends(db_dependency)):
        db.execute(delete(LoginSession).where(LoginSession.token_hash == request.state.login_session.token_hash))
        db.commit()
        response = JSONResponse(ok({'loggedOut': True}))
        response.delete_cookie('suixing_session', path='/')
        return response

    @app.get('/api/admin/users')
    def admin_users(q: str = Query('', max_length=60), page: int = Query(1, ge=1, le=1_000_000_000),
                    pageSize: int = Query(25, ge=1, le=100),
                    user=Depends(current_user), db=Depends(db_dependency)):
        if not is_admin(user):
            fail(403, '需要管理员权限', 'ADMIN_REQUIRED')
        query = q.strip()
        filters = [~User.username.startswith('demo_', autoescape=True)]
        if query:
            filters.append(or_(User.username.icontains(query, autoescape=True),
                               User.display_name.icontains(query, autoescape=True)))
        total = db.scalar(select(func.count()).select_from(User).where(*filters))
        page = min(page, max(1, (total + pageSize - 1) // pageSize))
        rows = db.execute(select(User.username, User.display_name, User.created_at).where(*filters)
                          .order_by(User.created_at.desc(), User.id.desc())
                          .offset((page - 1) * pageSize).limit(pageSize))
        return ok({'users': [{'username': name, 'displayName': display_name, 'createdAt': created}
                             for name, display_name, created in rows],
                   'page': page, 'pageSize': pageSize, 'total': total})

    @app.get('/api/trips')
    def trips(deleted: bool = False, user=Depends(current_user), db=Depends(db_dependency)):
        result = []
        for row, member in db.execute(select(Trip, Member).join(Member, Member.trip_id == Trip.id).where(Member.user_id == user.id)):
            if bool(row.data.get('deletedAt')) != deleted or (deleted and row.owner_id != user.id):
                continue
            value = read_scoped(db, row, member.role)
            summary = {k: v for k, v in value.items() if k != 'days'}
            summary['dates'] = [d['date'] for d in value['days']]
            summary['completedStops'] = sum(s.get('status') == 'COMPLETED' for d in value['days'] for s in d['stops'])
            result.append(summary)
        return ok(result)

    @app.delete('/api/trips/{trip_id}')
    def delete_trip(trip_id: str, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        return ok(set_trip_deleted(db, trip_id, user, body.expectedVersion, True))

    @app.post('/api/trips/{trip_id}/restore')
    def restore_deleted_trip(trip_id: str, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        return ok(set_trip_deleted(db, trip_id, user, body.expectedVersion, False))

    def blank_trip(body, user):
        prefs = {**copy.deepcopy(DEFAULT_PREFS), **(user.preferences or {})}
        if body.preferences:
            prefs.update(body.preferences.model_dump(exclude_unset=True))
        days, current = [], body.startDate
        while current <= body.endDate:
            days.append({'id': ident(), 'date': current.isoformat(), 'startAt': iso(datetime.combine(current, datetime.min.time().replace(hour=9), SHANGHAI)),
                         'endAt': iso(datetime.combine(current, datetime.min.time().replace(hour=21), SHANGHAI)), 'startLocation': None, 'endLocation': None, 'stops': [], 'legs': []})
            current += timedelta(days=1)
        value = {'id': ident(), 'title': body.title.strip(), 'city': body.city.strip(), 'adcode': body.adcode,
                 'contextMode': body.contextMode, 'timezone': 'Asia/Shanghai', 'startDate': body.startDate.isoformat(), 'endDate': body.endDate.isoformat(),
                 'status': 'ACTIVE', 'version': 1, 'displayLabel': 'v1', 'dataMode': 'LIVE', 'demoNow': None, 'preferences': prefs, 'days': days}
        return value

    @app.post('/api/trips')
    def create_trip(body: schemas.NewTrip, user=Depends(current_user), db=Depends(db_dependency)):
        row = new_trip(db, user, blank_trip(body, user))
        return ok(read_scoped(db, row))

    from .home_routes import install_home_routes
    prepare_plan = install_home_routes(app, current_user, db_dependency, limiter, blank_trip, travel_times, ok, checked_trip)

    @app.get('/api/trips/{trip_id}')
    def get_trip(trip_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        return ok(value)

    @app.patch('/api/trips/{trip_id}')
    def patch_trip(trip_id: str, body: schemas.TripPatch, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER'])
        value.update(body.model_dump(exclude_unset=True, exclude={'expectedVersion'}))
        return ok(commit_change(db, row, value, body.expectedVersion, user, '修改行程'))

    @app.patch('/api/trips/{trip_id}/date-range')
    def patch_trip_date_range(trip_id: str, body: schemas.TripDateRange, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        updated = copy.deepcopy(value)
        old_days = updated.get('days') or []
        new_dates, cursor = [], body.startDate
        while cursor <= body.endDate:
            new_dates.append(cursor)
            cursor += timedelta(days=1)

        def shift_ts(ts_val, delta_days):
            if not ts_val or delta_days == 0:
                return ts_val
            dt = datetime.fromisoformat(str(ts_val).replace('Z', '+00:00'))
            return iso(dt + timedelta(days=delta_days))

        new_days = []
        for idx, target_date in enumerate(new_dates):
            if idx < len(old_days):
                day_copy = copy.deepcopy(old_days[idx])
                old_date = date.fromisoformat(day_copy['date'])
                delta = (target_date - old_date).days
                day_copy['date'] = target_date.isoformat()
                day_copy['startAt'] = shift_ts(day_copy.get('startAt'), delta)
                day_copy['endAt'] = shift_ts(day_copy.get('endAt'), delta)
                for stop in day_copy.get('stops') or []:
                    for field_name in ('plannedStartAt', 'plannedEndAt', 'arrivalDeadline', 'forecastEndAt', 'actualStartAt', 'actualEndAt'):
                        if stop.get(field_name):
                            stop[field_name] = shift_ts(stop[field_name], delta)
                new_days.append(day_copy)
            else:
                new_days.append({
                    'id': ident(), 'date': target_date.isoformat(),
                    'startAt': iso(datetime.combine(target_date, datetime.min.time().replace(hour=9), SHANGHAI)),
                    'endAt': iso(datetime.combine(target_date, datetime.min.time().replace(hour=21), SHANGHAI)),
                    'startLocation': None, 'endLocation': None, 'stops': [], 'legs': [],
                })
        updated['startDate'] = body.startDate.isoformat()
        updated['endDate'] = body.endDate.isoformat()
        updated['days'] = new_days
        validate_formal(updated)
        reason = f'调整行程日期为 {updated["startDate"]} 至 {updated["endDate"]}（共 {len(new_days)} 天）'
        return ok(commit_change(db, row, updated, body.expectedVersion, user, reason))

    @app.post('/api/trips/{trip_id}/import-guide')
    async def import_guide_parse(trip_id: str, body: schemas.GuideImportParseRequest, user=Depends(current_user), db=Depends(db_dependency)):
        from .travel_extras import parse_guide_text
        _, value = checked_trip(db, trip_id, user, roles=['OWNER', 'EDITOR'])
        if not limiter.allowed((user.id, 'import-guide'), 10):
            fail(429, '解析攻略过于频繁，请稍后再试')
        snapshot = copy.deepcopy(value)
        db.close()
        try:
            parsed = await asyncio.to_thread(parse_guide_text, snapshot, body.text)
        except GuideError as error:
            fail(error.status, error.message, error.code)
        return ok(parsed)

    @app.post('/api/trips/{trip_id}/import-guide/apply')
    def import_guide_apply(trip_id: str, body: schemas.GuideImportApplyRequest, user=Depends(current_user), db=Depends(db_dependency)):
        from .travel_extras import apply_imported_days
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        updated = apply_imported_days(copy.deepcopy(value), body.days, mode=body.mode)
        validate_formal(updated)
        total = sum(len(d.get('stops') or []) for d in body.days)
        return ok(commit_change(db, row, updated, body.expectedVersion, user, f'从攻略文本导入 {total} 个景点'))

    @app.post('/api/trips/{trip_id}/packing-list/generate')
    async def packing_list_generate(trip_id: str, body: schemas.PackingListRequest, user=Depends(current_user), db=Depends(db_dependency)):
        from .travel_extras import generate_packing_list
        _, value = checked_trip(db, trip_id, user)
        if not limiter.allowed((user.id, 'packing-list'), 10):
            fail(429, '生成打包清单过于频繁，请稍后再试')
        target_date = body.date or value.get('startDate')
        cond = trip_conditions(value, target_date) if target_date else {}
        weather = cond.get('weather') if isinstance(cond, dict) else None
        snapshot = copy.deepcopy(value)
        db.close()
        result = await asyncio.to_thread(generate_packing_list, snapshot, weather)
        return ok(result)

    @app.get('/api/trips/{trip_id}/stops/{stop_id}/nearby-food')
    async def stop_nearby_food(trip_id: str, stop_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        from .travel_extras import search_nearby_food
        _, value = checked_trip(db, trip_id, user)
        target_stop = None
        for d in value.get('days') or []:
            for s in d.get('stops') or []:
                if s.get('id') == stop_id:
                    target_stop = s
                    break
            if target_stop:
                break
        if not target_stop:
            fail(404, '未找到对应景点节点')
        place = target_stop.get('place') or {}
        place_name = place.get('name') or target_stop.get('title') or value.get('city') or ''
        lon = place.get('lon') if target_stop.get('sourceType') != 'MOCK' else None
        lat = place.get('lat') if target_stop.get('sourceType') != 'MOCK' else None
        city = value.get('city') or ''
        db.close()
        try:
            result = await asyncio.to_thread(search_nearby_food, city, place_name, lon=lon, lat=lat)
        except GuideError as error:
            fail(error.status, error.message, error.code)
        return ok(result)

    @app.post('/api/trips/{trip_id}/reschedule')
    def reschedule(trip_id:str,body:schemas.RescheduleRequest,user=Depends(current_user),db=Depends(db_dependency)):
        _,value=checked_trip(db,trip_id,user,body.expectedVersion,['OWNER','EDITOR'])
        if not limiter.allowed((user.id,'reschedule'),4):fail(429,'设置出行时间较频繁，请稍后重试')
        try:updated=future_copy(value,body.departureAt,body.dailyEndTime)
        except ValueError as error:fail(422,str(error),'INVALID_FUTURE_SCHEDULE')
        validate_formal(updated)
        row=new_trip(db,user,updated,reason='设置未来出行时间，保留原行程记录')
        return ok({'trip':read_scoped(db,row),'sourceTripId':trip_id,'verifiedFuture':True,
                   'futureStartAt':updated['days'][0]['startAt'],'serverNow':utcnow()})

    @app.get('/api/trips/{trip_id}/days/{day_date}/dashboard')
    def dashboard(trip_id: str, day_date: date, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        revisions = list(db.scalars(select(Revision).where(Revision.trip_id == trip_id).order_by(Revision.version.desc()).limit(8)))
        data = build_dashboard(value, day_date.isoformat(), revisions=[revision_view(r) for r in revisions], conditions=trip_conditions(value, day_date.isoformat()))
        data['capabilities'] = providers.capabilities(demo_enabled)
        return ok(place_photos.attach_saved(data))

    def ai_conditions(value, selected_date):
        try:
            weather_search.search(value['city'], target_date=weather_target_date(selected_date))
            return trip_conditions(value, selected_date)
        except deepseek.GuideError as error:
            if error.code in ('DEEPSEEK_AUTH_FAILED', 'DEEPSEEK_BALANCE_LOW', 'AI_GENERATION_CANCELLED'):
                raise
            result = trip_conditions(value, selected_date)
            result['weather'] = {'city': value['city'], 'date': datetime.now(SHANGHAI).date().isoformat(),
                                 'temperatureC': None, 'description': '未查找到天气', 'sourceType': 'UNKNOWN',
                                 'status': 'UNAVAILABLE', 'fetchedAt': None, 'reportedAt': None}
            result['warnings'].append({'code': error.code, 'message': error.message})
            return result

    def other_days_only(db, trip_id, base, version, selected_date):
        # Only an uninterrupted sequence of explicit adoptions on other dates is safe.
        if not 0 < version - base <= 14:
            return False
        changes = db.scalars(select(Revision.changes).where(
            Revision.trip_id == trip_id, Revision.version > base, Revision.version <= version)).all()
        return len(changes) == version-base and all(
            len(items)==1 and items[0].get('type')=='AI_ITINERARY'
            and items[0].get('date') and items[0]['date']!=selected_date for items in changes)

    def usable_preview(db, proposal, value, selected_date):
        if not proposal or proposal.trip_id != value['id'] or proposal.data.get('kind')!='AI_ITINERARY':
            return False
        if proposal.data.get('date') != selected_date or proposal.state not in ('READY','STALE'):
            return False
        if proposal.base_version == value['version']:
            return proposal.state == 'READY'
        return other_days_only(db, value['id'], proposal.base_version, value['version'], selected_date)

    def saved_result(value,selected_date,kind,db):
        key=(value['id'],selected_date,value['version'],kind)
        result=saved_ai.get(key)
        day=next((day for day in value['days'] if day['date']==selected_date),None)
        if day is None:fail(404,'所选日期不在行程中','DAY_NOT_FOUND')
        if result is None:
            # Earlier versions already persisted AI proposals in the database.
            # Reuse those paid-for results as well, including a just-adopted day.
            proposals=db.scalars(select(Simulation).where(Simulation.trip_id==value['id'],
                Simulation.state.in_(['READY','ADOPTED','STALE']), Simulation.base_version>=value['version']-14).order_by(Simulation.created_at.desc()))
            for proposal in proposals:
                data=proposal.data
                if data.get('kind')!='AI_ITINERARY' or data.get('date')!=selected_date:continue
                restored=copy.deepcopy(data.get('proposal') or {})
                if kind=='GUIDE' and restored.get('provider')=='LOCAL':continue
                if kind=='ITINERARY' and not day['stops'] and usable_preview(db,proposal,value,selected_date):
                    restored['baseVersion']=value['version']
                    restored['proposalId']=proposal.id
                elif proposal.state=='ADOPTED' and proposal.adopted_version==value['version'] and day['stops']:
                    restored.update(baseVersion=value['version'],isProposal=False,stops=copy.deepcopy(day['stops']),legs=copy.deepcopy(day['legs']))
                    restored.pop('proposalId',None)
                else:continue
                if saved_ai.matches(key,restored):
                    saved_ai.put(key,restored);result=saved_ai.get(key);break
        if result is None and day['stops']:
            alternative=saved_ai.get((*key[:3],'GUIDE' if kind=='ITINERARY' else 'ITINERARY'))
            if alternative and alternative.get('provider')!='LOCAL' and not alternative.get('isProposal'):
                result=({**alternative,'isProposal':False,'stops':copy.deepcopy(day['stops']),'legs':copy.deepcopy(day['legs'])}
                        if kind=='ITINERARY' else alternative)
        if result and result.get('isProposal'):
            proposal=db.get(Simulation,result.get('proposalId'))
            if day['stops'] or not usable_preview(db,proposal,value,selected_date):
                saved_ai.discard(key);return None
            result['timeExpired']=itinerary.proposal_expired(value,result)
        return result

    @app.get('/api/trips/{trip_id}/days/{day_date}/ai-guide')
    def get_saved_guide(trip_id:str,day_date:date,expectedVersion:int|None=None,user=Depends(current_user),db=Depends(db_dependency)):
        _,value=checked_trip(db,trip_id,user,expectedVersion)
        result=saved_result(value,day_date.isoformat(),'GUIDE',db)
        return ok({'status':'AVAILABLE' if result else 'NOT_GENERATED','result':result})

    @app.get('/api/trips/{trip_id}/days/{day_date}/ai-itinerary')
    def get_saved_itinerary(trip_id:str,day_date:date,expectedVersion:int|None=None,user=Depends(current_user),db=Depends(db_dependency)):
        _,value=checked_trip(db,trip_id,user,expectedVersion)
        result=saved_result(value,day_date.isoformat(),'ITINERARY',db)
        return ok({'status':'AVAILABLE' if result else 'NOT_GENERATED','result':result})

    async def execute_ai_generation(request: Request, user, trip_id: str, selected_date: str, body: schemas.AIGenerationRequest, kind: str, roles, generate_fn):
        key = (trip_id, selected_date, body.expectedVersion, kind)
        supersede = bool(body.supersede or body.refresh)
        while True:
            def check_initial():
                with session_factory() as db:
                    _, value = checked_trip(db, trip_id, user, body.expectedVersion, roles)
                    cached = saved_result(value, selected_date, kind, db)
                    return value, cached
            _, cached = await asyncio.to_thread(check_initial)
            if cached and not body.refresh:
                return ok(cached)
            if await request.is_disconnected():
                return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')

            flight_role, flight = saved_ai.acquire_flight(key, supersede=supersede)
            supersede = False
            if flight_role == 'wait':
                while not flight.done.is_set():
                    if await request.is_disconnected():
                        return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')
                    await asyncio.sleep(0.03)
                if flight.result is not None and not flight.cancelled.is_set():
                    def recheck_waiter():
                        with session_factory() as db:
                            checked_trip(db, trip_id, user, body.expectedVersion, roles)
                    await asyncio.to_thread(recheck_waiter)
                    return ok({**copy.deepcopy(flight.result), 'cached': True})
                if flight.error is not None and not flight.cancelled.is_set():
                    raise flight.error
                continue

            try:
                def preflight():
                    with session_factory() as db:
                        _, latest = checked_trip(db, trip_id, user, body.expectedVersion, roles)
                        existing = saved_result(latest, selected_date, kind, db)
                        if existing and not body.refresh:
                            return latest, existing
                        if kind == 'ITINERARY':
                            if latest['status'] == 'ARCHIVED':
                                fail(422, '已归档行程只能查看')
                            selected_day = next(day for day in latest['days'] if day['date'] == selected_date)
                            if latest.get('dataMode') != 'DEMO' and not selected_day['stops'] and itinerary.parsed(selected_day['endAt']) <= effective_now(latest):
                                fail(422, '当天预设时间已过，请先设置未来出行日期。', 'AI_SCHEDULE_EXPIRED')
                        if (kind != 'ITINERARY' or selected_day['stops']) and not deepseek.capability()['available']:
                            fail(503, '请先配置AI接口。' if kind == 'ITINERARY' else '请在本地配置AI接口后重试。', 'DEEPSEEK_NOT_CONFIGURED')
                        if not limiter.allowed((user.id, 'ai-guide'), 20):
                            fail(429, 'AI攻略每分钟最多生成20次，请稍后重试。', 'AI_GUIDE_RATE_LIMITED')
                        other_places = []
                        if kind == 'ITINERARY' and len(latest.get('days', [])) > 1:
                            seen_p = set()
                            for d in latest['days']:
                                if d['date'] == selected_date:
                                    continue
                                for s in d.get('stops') or []:
                                    for nm in (s.get('title'), (s.get('place') or {}).get('name')):
                                        nm_s = str(nm or '').strip()
                                        if nm_s and nm_s.casefold() not in seen_p:
                                            seen_p.add(nm_s.casefold())
                                            other_places.append(nm_s)
                                if not d.get('stops'):
                                    other_saved = saved_result(latest, d['date'], 'ITINERARY', db)
                                    for s in (other_saved or {}).get('stops') or []:
                                        for nm in (s.get('title'), (s.get('place') or {}).get('name')):
                                            nm_s = str(nm or '').strip()
                                            if nm_s and nm_s.casefold() not in seen_p:
                                                seen_p.add(nm_s.casefold())
                                                other_places.append(nm_s)
                        return latest, existing, other_places

                latest, existing, other_places = await asyncio.to_thread(preflight)
                if existing is not None and not body.refresh:
                    saved_ai.finish_flight_cached(key, flight, existing)
                    return ok(existing)

                blank = kind == 'ITINERARY' and not next(d for d in latest['days'] if d['date']==selected_date)['stops']
                budget = min(ai_budget, 82.0 if blank else 85.0)
                drafts = []
                async def run_work():
                    with deepseek.generation_deadline(budget, cancel_event=flight.cancelled):
                        if not blank:
                            return await asyncio.to_thread(generate_fn, latest)
                        if not deepseek.capability()['available']:
                            route = itinerary.backup_route(latest, selected_date)
                            if not route:
                                fail(422, '当天没有合适的内置路线，请手动添加地点或在首页自选景点。', 'NO_LOCAL_ROUTE')
                            route['summary'] = '本地规划根据内置景点和可用时间安排，保存前请核实交通与开放时间。'
                            return route
                        try:
                            conditions = await asyncio.wait_for(
                                asyncio.to_thread(ai_conditions, latest, selected_date), timeout=3.0)
                        except asyncio.TimeoutError:
                            conditions = {'weather': {'status':'UNAVAILABLE', 'sourceType':'UNKNOWN'}, 'warnings':[]}
                        if flight.cancelled.is_set():
                            raise deepseek.GenerationCancelled()
                        if other_places:
                            conditions = {**conditions, 'otherDaysPlaces': other_places}
                        return await asyncio.to_thread(generate_fn, latest, conditions, drafts.append)

                done_flag = False
                async def watch_disconnect():
                    while not done_flag and not flight.cancelled.is_set():
                        if await request.is_disconnected():
                            saved_ai.cancel_flight(key, flight)
                            return
                        await asyncio.sleep(0.03)

                watcher = asyncio.create_task(watch_disconnect())
                try:
                    try:
                        result = await asyncio.wait_for(run_work(), budget)
                    except asyncio.TimeoutError as exc:
                        raise deepseek.GuideError(504, 'DEEPSEEK_TIMEOUT', 'AI 攻略生成超时，原有行程未变化。') from exc
                except deepseek.GenerationCancelled:
                    saved_ai.cancel_flight(key, flight)
                    return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')
                except deepseek.GuideError as error:
                    if not blank or error.code not in ('DEEPSEEK_TIMEOUT', 'DEEPSEEK_UNAVAILABLE', 'DEEPSEEK_RATE_LIMITED', 'AI_ITINERARY_INVALID', 'AI_TRAVEL_UNAVAILABLE'):
                        fail(error.status, error.message, error.code)
                    if flight.cancelled.is_set() or await request.is_disconnected():
                        saved_ai.cancel_flight(key, flight)
                        return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')
                    if existing and existing.get('timeExpired'):
                        existing = None
                    result = existing or (drafts[0] if drafts else itinerary.backup_route(latest, selected_date))
                    logging.getLogger(__name__).warning('Empty itinerary %s, recovery=%s', error.code,
                                                       'cached' if existing else 'draft' if drafts else 'local' if result else 'none')
                    if not result:
                        fail(error.status, error.message, error.code)
                    if existing:
                        saved_ai.finish_flight_cached(key, flight, existing)
                        return ok({**existing, 'cached': True, 'refreshFailed': True})
                finally:
                    done_flag = True
                    watcher.cancel()
                    try:
                        await watcher
                    except asyncio.CancelledError:
                        pass

                if flight.cancelled.is_set() or await request.is_disconnected():
                    saved_ai.cancel_flight(key, flight)
                    return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')

                def commit_work():
                    def persist_proposal(res):
                        with session_factory() as db:
                            row, _ = access(db, trip_id, user, roles)
                            if row.version != body.expectedVersion and not (
                                    blank and other_days_only(db, trip_id, body.expectedVersion, row.version, selected_date)):
                                fail(409, '行程版本已经变化，请刷新后重试', 'VERSION_CONFLICT')
                            if kind == 'ITINERARY' and res.get('isProposal'):
                                proposal_id = ident()
                                res['proposalId'] = proposal_id
                                db.add(Simulation(id=proposal_id, trip_id=trip_id, actor_id=user.id,
                                                  base_version=body.expectedVersion, state='READY' if row.version==body.expectedVersion else 'STALE',
                                                  data={'kind': 'AI_ITINERARY', 'date': selected_date, 'proposal': res}))
                                db.commit()
                        return res
                    return saved_ai.commit_flight(key, flight, result, persist_fn=persist_proposal)

                stored = await asyncio.to_thread(commit_work)
                if stored is None:
                    return error_response(499, 'AI_GENERATION_CANCELLED', '已取消本次生成。')
                return ok(stored)
            except Exception as err:
                saved_ai.fail_flight(key, flight, err)
                raise

    @app.post('/api/trips/{trip_id}/days/{day_date}/ai-guide')
    async def ai_guide(trip_id:str,day_date:date,body:schemas.AIGenerationRequest,request:Request,user=Depends(current_user)):
        selected_date=day_date.isoformat()
        return await execute_ai_generation(
            request, user, trip_id, selected_date, body, 'GUIDE', None,
            lambda value: deepseek.generate_guide(value, selected_date, ai_conditions(value, selected_date), transport=deepseek_transport),
        )

    @app.post('/api/trips/{trip_id}/days/{day_date}/ai-itinerary')
    async def ai_itinerary(trip_id:str,day_date:date,body:schemas.AIGenerationRequest,request:Request,user=Depends(current_user)):
        selected_date=day_date.isoformat()
        return await execute_ai_generation(
            request, user, trip_id, selected_date, body, 'ITINERARY', ['OWNER', 'EDITOR'],
            lambda value, conditions=None, on_draft=None: itinerary.generate_itinerary(value, selected_date, conditions or ai_conditions(value, selected_date), transport=deepseek_transport,
                                                       travel_times=travel_times.for_day, on_draft=on_draft),
        )

    @app.post('/api/trips/{trip_id}/days/{day_date}/ai-itinerary/{proposal_id}/apply')
    def apply_ai_itinerary(trip_id: str, day_date: date, proposal_id: str, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, roles=['OWNER'])
        proposal = db.get(Simulation, proposal_id)
        if (not proposal or proposal.trip_id != trip_id or proposal.data.get('kind') != 'AI_ITINERARY'
                or proposal.data.get('date') != day_date.isoformat()):
            fail(404, 'AI行程建议不存在')
        if proposal.state == 'ADOPTED':
            if row.version == proposal.adopted_version:
                revision = db.scalar(select(Revision).where(Revision.trip_id == trip_id, Revision.version == row.version))
                return ok({'trip': value, 'revision': revision_view(revision)})
            fail(409, '该建议已保存，之后行程又有变化，请刷新。', 'VERSION_CONFLICT')
        if row.version != body.expectedVersion or not usable_preview(db, proposal, value, day_date.isoformat()):
            fail(409, '行程已变化，请重新生成。', 'VERSION_CONFLICT')
        if itinerary.proposal_expired(value,proposal.data['proposal']):
            fail(422,'该建议的出发时间已过，请先重新安排时间或重新生成；已生成的攻略仍会保留。','AI_PROPOSAL_TIME_EXPIRED')
        day = next((day for day in value['days'] if day['date'] == day_date.isoformat()), None)
        if not day or day['stops']:
            fail(409, '当天已有安排，请刷新后查看，不能覆盖。', 'VERSION_CONFLICT')
        day['stops'] = copy.deepcopy(proposal.data['proposal']['stops'])
        day['legs'] = copy.deepcopy(proposal.data['proposal']['legs'])
        validate_formal(value)
        reason = '保存备用路线' if proposal.data['proposal'].get('provider') == 'LOCAL' else '保存AI生成的今日行程'
        saved, revision = save_trip(db, row, value, body.expectedVersion, user, reason, [{'type': 'AI_ITINERARY', 'date': day_date.isoformat(), 'description': reason+'，地点及交通待核实。'}])
        proposal.state, proposal.adopted_version = 'ADOPTED', saved['version']
        db.commit()
        # Adoption must not discard the already-paid-for guide at the new version.
        adopted={**copy.deepcopy(proposal.data['proposal']),'baseVersion':saved['version'],'isProposal':False,
                 'stops':copy.deepcopy(day['stops']),'legs':copy.deepcopy(day['legs']),
                 'notice':'已保存到今日行程，地点开放及实际交通仍需核实。'}
        adopted.pop('proposalId',None)
        for kind in (('ITINERARY',) if adopted.get('provider')=='LOCAL' else ('ITINERARY','GUIDE')):
            saved_ai.put((trip_id,day_date.isoformat(),saved['version'],kind),adopted)
        saved['role'] = 'OWNER'
        return ok({'trip': saved, 'revision': revision_view(revision)})

    @app.get('/api/trips/{trip_id}/days/{day_date}/rain')
    def daily_rain(trip_id: str, day_date: date, user=Depends(current_user), db=Depends(db_dependency)):
        from .rain import trip_rain
        _, value = checked_trip(db, trip_id, user)
        day = next((d for d in value['days'] if d['date'] == day_date.isoformat()), None)
        if not day:
            fail(404, '所选日期不在行程中')
        if not limiter.allowed((user.id, 'daily-rain'), 30):
            fail(429, '查询过于频繁')
        db.close()
        return ok(trip_rain(day, datetime.now(SHANGHAI).date(), value['city']))

    @app.get('/api/home/forecast')
    def home_forecast(city: str = Query(min_length=1, max_length=40), user=Depends(current_user)):
        if not city.strip():
            fail(422, '请选择目的地')
        if not limiter.allowed((user.id, 'home-forecast'), 20):
            fail(429, '天气查询过于频繁')
        return ok(weather_search.home_forecast(city.strip()))

    @app.post('/api/trips/{trip_id}/days/{day_date}/weather-search')
    def search_weather(trip_id: str, day_date: date, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user, body.expectedVersion)
        selected_date = day_date.isoformat()
        if not any(day['date'] == selected_date for day in value['days']):
            fail(404, '所选日期不在行程中', 'DAY_NOT_FOUND')
        if not limiter.allowed((user.id, 'weather-search'), 4):
            fail(429, '天气每分钟最多查询4次，请稍后重试。', 'WEATHER_RATE_LIMITED')
        db.rollback()
        try:
            weather_search.search(value['city'], target_date=weather_target_date(selected_date))
        except deepseek.GuideError as error:
            fail(error.status, error.message, error.code)
        db.expire_all()
        checked_trip(db, trip_id, user, body.expectedVersion)
        return ok(trip_conditions(value, selected_date))

    @app.get('/api/preferences')
    def personal_preferences(user=Depends(current_user)):
        return ok(user.preferences or DEFAULT_PREFS)

    @app.patch('/api/preferences')
    def save_personal_preferences(body: schemas.Preferences, user=Depends(current_user), db=Depends(db_dependency)):
        user.preferences = {**(user.preferences or DEFAULT_PREFS), **body.model_dump(exclude_unset=True)}
        db.commit()
        return ok(user.preferences)

    @app.patch('/api/trips/{trip_id}/preferences')
    def trip_preferences(trip_id: str, body: schemas.VersionedPreferences, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        value['preferences'].update(body.model_dump(exclude_unset=True, exclude={'expectedVersion'}))
        return ok(commit_change(db, row, value, body.expectedVersion, user, '更新行程偏好'))

    def invalidate_legs(day, stop_id=None):
        for leg in day['legs']:
            if stop_id is None or stop_id in (leg['fromStopId'], leg['toStopId']):
                leg.update(durationMinutes=None, distanceMeters=None, walkingMeters=None, estimatedCostCents=None,
                           sourceType='UNKNOWN', provider=None, fetchedAt=utcnow())

    def rebuild_adjacency(day):
        existing = {(l['fromStopId'], l['toStopId']): l for l in day['legs']}
        day['legs'] = [existing.get((a['id'], b['id'])) or {'id': ident(), 'fromStopId': a['id'], 'toStopId': b['id'], 'mode': 'WALK', 'distanceMeters': None, 'durationMinutes': None, 'walkingMeters': None, 'estimatedCostCents': None, 'sourceType': 'UNKNOWN', 'fetchedAt': utcnow(), 'provider': None} for a, b in zip(day['stops'], day['stops'][1:])]

    def validate_formal(value):
        conflicts = validate_trip(value)
        if conflicts:
            fail(422, conflicts[0]['message'])

    @app.post('/api/trips/{trip_id}/stops')
    def add_stop(trip_id: str, body: schemas.AddStop, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        day = next((d for d in value['days'] if d['date'] == body.date.isoformat()), None)
        if not day:
            fail(422, '日期不属于当前行程')
        if len(day['stops']) >= 20:
            fail(422, '每天最多20个活动')
        stop = body.stop.model_dump(mode='json')
        for key in ('plannedStartAt', 'plannedEndAt'):
            dt = datetime.fromisoformat(stop[key].replace('Z', '+00:00'))
            if dt.astimezone(SHANGHAI).date().isoformat() != day['date']:
                fail(422, '活动时间必须在所选日期内')
            stop[key] = iso(dt)
        if not stop['place']:
            stop['place'] = {'id': ident(), 'name': stop['title'], 'address': '', 'lat': None, 'lon': None, 'coordSystem': 'GCJ02', 'indoor': None, 'openingWindows': None}
        stop.update(id=ident(), order=len(day['stops']), actualStartAt=None, actualEndAt=None, forecastEndAt=None, status='PLANNED', sourceType='USER')
        day['stops'].append(stop)
        day['stops'].sort(key=lambda s: (s['plannedStartAt'], s['order']))
        for index, item in enumerate(day['stops']):
            item['order'] = index
        rebuild_adjacency(day)
        validate_formal(value)
        return ok(commit_change(db, row, value, body.expectedVersion, user, '添加活动'))

    @app.patch('/api/trips/{trip_id}/stops/{stop_id}')
    def edit_stop(trip_id: str, stop_id: str, body: schemas.EditStop, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        day, stop = find_stop(value, stop_id)
        if stop['status'] in ('COMPLETED', 'IN_PROGRESS'):
            fail(422, '已开始活动请使用进度操作，不能覆盖实际记录')
        allowed = set(schemas.StopInput.model_fields)
        if not body.changes or set(body.changes) - allowed:
            fail(422, '存在不允许编辑的字段')
        validated = schemas.StopInput.model_validate({**{k: v for k, v in stop.items() if k in allowed}, 'sourceType': 'USER', **body.changes}).model_dump(mode='json')
        for key in ('plannedStartAt', 'plannedEndAt'):
            dt = datetime.fromisoformat(validated[key].replace('Z', '+00:00'))
            if dt.astimezone(SHANGHAI).date().isoformat() != day['date']:
                fail(422, '活动时间必须在所选日期内')
            validated[key] = iso(dt)
        if stop['timeLocked'] and any(validated[k] != stop[k] for k in ('plannedStartAt', 'plannedEndAt')):
            fail(422, '请先明确解除时间锁定，再修改预约时间')
        if ((stop['timeLocked'] and not validated['timeLocked']) or (stop['mustKeep'] and not validated['mustKeep'])) and value['role'] != 'OWNER':
            fail(403, '只有负责人可以解除硬性约束')
        place_changed = validated.get('place') != stop.get('place')
        stop.update(validated)
        if place_changed:
            invalidate_legs(day, stop_id)
        validate_formal(value)
        return ok(commit_change(db, row, value, body.expectedVersion, user, '编辑活动', [{'type': 'EDIT', 'stopId': stop_id, 'title': stop['title']}]))

    @app.post('/api/trips/{trip_id}/reorder')
    def reorder(trip_id: str, body: schemas.Reorder, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        day = next((d for d in value['days'] if d['date'] == body.date.isoformat()), None)
        if not day or len(set(body.stopIds)) != len(day['stops']) or set(body.stopIds) != {s['id'] for s in day['stops']}:
            fail(422, '排序必须包含当天所有活动且不能重复')
        by_id = {s['id']: s for s in day['stops']}
        for i, sid in enumerate(body.stopIds):
            if by_id[sid]['status'] in ('COMPLETED', 'IN_PROGRESS') and by_id[sid]['order'] != i:
                fail(422, '已开始或已完成的活动不能重排')
        day['stops'] = [by_id[sid] for sid in body.stopIds]
        for i, stop in enumerate(day['stops']):
            stop['order'] = i
        rebuild_adjacency(day)
        validate_formal(value)
        return ok(commit_change(db, row, value, body.expectedVersion, user, '调整活动顺序'))

    # Specific /ticket route below is POST too, so use explicit progress paths
    # rather than a catch-all that would swallow file upload requests.
    def progress_action(trip_id, stop_id, action, body, user, db):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        day, stop = find_stop(value, stop_id)
        now = effective_now(value)
        if now.astimezone(SHANGHAI).date().isoformat() != day['date']:
            fail(422, '只能更新当前行程日期的实际进度')
        at = iso(now)
        if action == 'start':
            if stop['status'] != 'PLANNED' or any(s['status'] == 'IN_PROGRESS' for d in value['days'] for s in d['stops']):
                fail(422, '请先处理当前活动，或刷新活动状态')
            if any(s['order'] < stop['order'] and s['status'] == 'PLANNED' for s in day['stops']):
                fail(422, '请先处理前面的未开始活动')
            stop.update(status='IN_PROGRESS', actualStartAt=at, forecastEndAt=iso(now + timedelta(minutes=stop['durationMinutes'])))
        elif action == 'complete':
            if stop['status'] != 'IN_PROGRESS':
                fail(422, '只能完成正在进行的活动')
            if stop.get('actualStartAt') and datetime.fromisoformat(stop['actualStartAt'].replace('Z', '+00:00')) > now:
                fail(422, '结束时间不能早于开始时间')
            stop.update(status='COMPLETED', actualEndAt=at)
        else:
            if stop['mustKeep'] or stop['timeLocked']:
                fail(422, '请先由负责人明确解除必须保留或时间锁定约束')
            if not body.note.strip():
                fail(422, '请填写跳过或提前结束原因')
            if stop['status'] == 'IN_PROGRESS':
                if not body.confirmEndCurrent:
                    fail(422, '请明确确认提前结束当前活动，已游览记录将保留')
                stop.update(status='COMPLETED', actualEndAt=at)
            elif stop['status'] == 'PLANNED':
                stop['status'] = 'SKIPPED'
            else:
                fail(422, '该活动已经结束')
        reason = {'start': '开始活动', 'complete': '完成活动', 'skip': '跳过或提前结束活动'}[action]
        return ok(commit_change(db, row, value, body.expectedVersion, user, reason, [{'type': action.upper(), 'stopId': stop_id, 'title': stop['title'], 'description': body.note}]))

    @app.post('/api/trips/{trip_id}/stops/{stop_id}/start')
    def start(trip_id: str, stop_id: str, body: schemas.Action, user=Depends(current_user), db=Depends(db_dependency)):
        return progress_action(trip_id, stop_id, 'start', body, user, db)

    @app.post('/api/trips/{trip_id}/stops/{stop_id}/complete')
    def complete(trip_id: str, stop_id: str, body: schemas.Action, user=Depends(current_user), db=Depends(db_dependency)):
        return progress_action(trip_id, stop_id, 'complete', body, user, db)

    @app.post('/api/trips/{trip_id}/stops/{stop_id}/skip')
    def skip(trip_id: str, stop_id: str, body: schemas.Action, user=Depends(current_user), db=Depends(db_dependency)):
        return progress_action(trip_id, stop_id, 'skip', body, user, db)

    @app.post('/api/trips/{trip_id}/changes/parse')
    def parse(trip_id: str, body: schemas.ParseRequest, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user, roles=['OWNER', 'EDITOR'])
        if not limiter.allowed((user.id, 'parse'), 15):
            fail(429, '解析较频繁，请稍后重试')
        return ok(providers.assisted_parse(body.text, value, body.date.isoformat(), transport=deepseek_transport))

    @app.post('/api/trips/{trip_id}/assistant')
    async def trip_assistant(trip_id: str, body: schemas.AssistantRequest, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        selected_date = body.date.isoformat()
        if not any(d['date'] == selected_date for d in value['days']):
            fail(404, '所选日期不在行程中', 'DAY_NOT_FOUND')
        if not limiter.allowed((user.id, 'assistant'), 12):
            fail(429, 'AI 助手对话较频繁，请稍后重试。', 'ASSISTANT_RATE_LIMITED')
        cached_weather = (weather_search.cached(value['city'], target_date=selected_date)
                          or weather_search.cached(value['city'], target_date=selected_date, forecast_only=True)
                          or weather_search.cached(value['city']))
        history = [item.model_dump() for item in body.history]
        db.rollback()
        try:
            result = await asyncio.to_thread(
                assistant.ask_assistant,
                value,
                selected_date,
                body.text,
                history=history,
                weather=cached_weather,
                transport=deepseek_transport,
            )
        except deepseek.GuideError as error:
            fail(error.status, error.message, error.code)
        plan = result.get('suggestedAction') or {}
        if plan.get('type') == 'PLAN_TRIP':
            owner = user.id
            fresh = blank_trip(schemas.NewTrip(title=f"{plan['city']}{len(plan['days'])}日游",
                city=plan['city'], startDate=plan['startDate'], endDate=plan['endDate']), user)
            db.rollback()
            action = await asyncio.to_thread(prepare_plan, owner, value, plan, fresh)
            result['suggestedAction'] = action
            result['reply'] = action.pop('summary')
        return ok(result)

    @app.post('/api/trips/{trip_id}/simulations')
    def simulation(trip_id: str, body: schemas.SimulationRequest, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        if value['status'] == 'ARCHIVED':
            fail(422, '已归档行程只能查看')
        if not limiter.allowed((user.id, 'simulation'), 15):
            fail(429, '推演较频繁，请稍后重试')
        scenario, parameters, interpretation_mode = body.scenario, body.parameters, 'RULE'
        if scenario == 'CUSTOM':
            parsed = providers.assisted_parse(str(parameters.get('text', '')), value, body.date.isoformat(), transport=deepseek_transport)
            if parsed['status'] == 'READY':
                scenario, parameters, interpretation_mode = parsed['scenario'], parsed['parameters'], parsed['mode']
        result = simulate(value, body.date.isoformat(), scenario, parameters)
        result['interpretationMode'] = interpretation_mode
        sim = Simulation(trip_id=trip_id, actor_id=user.id, base_version=value['version'], data=result)
        db.add(sim)
        db.add(ChangeEvent(trip_id=trip_id, actor_id=user.id, data={'date': body.date.isoformat(), 'scenario': body.scenario, 'parameters': body.parameters, 'sourceType': 'USER'}))
        db.commit()
        return ok({**sim.data, 'id': sim.id, 'tripId': trip_id, 'state': sim.state, 'createdAt': sim.created_at})

    @app.get('/api/trips/{trip_id}/simulations/{simulation_id}')
    def get_simulation(trip_id: str, simulation_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        access(db, trip_id, user)
        sim = db.get(Simulation, simulation_id)
        if not sim or sim.trip_id != trip_id:
            fail(404, '推演不存在')
        return ok({**sim.data, 'id': sim.id, 'tripId': trip_id, 'state': sim.state, 'createdAt': sim.created_at})

    @app.post('/api/trips/{trip_id}/simulations/{simulation_id}/apply')
    def apply_simulation(trip_id: str, simulation_id: str, body: schemas.AdoptRequest, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, roles=['OWNER'])
        sim = db.get(Simulation, simulation_id)
        if not sim or sim.trip_id != trip_id:
            fail(404, '推演不存在')
        if sim.data.get('kind') == 'AI_ITINERARY':
            fail(422, '请使用AI行程的保存入口')
        if sim.state == 'ADOPTED':
            if sim.adopted_candidate_id == body.candidateId and row.version == sim.adopted_version:
                rev = db.scalar(select(Revision).where(Revision.trip_id == trip_id, Revision.version == sim.adopted_version))
                return ok({'trip': value, 'revision': revision_view(rev), 'simulation': {'id': sim.id, 'state': sim.state}})
            fail(409, '此推演已经被采用且后续行程已变化')
        if sim.state != 'READY' or row.version != body.expectedVersion or sim.base_version != row.version:
            fail(409, '方案已过期，请根据最新行程重新推演', 'STALE_SIMULATION')
        candidate = next((c for c in sim.data['candidates'] if c['id'] == body.candidateId), None)
        if not candidate or candidate['feasibility'] == 'INFEASIBLE' or candidate.get('conflicts'):
            fail(422, '该方案不可采用')
        required = {w['code'] for w in candidate.get('warnings', [])} if candidate['feasibility'] == 'CONDITIONAL' else set()
        if not required.issubset(body.acknowledgedWarnings):
            fail(422, '请先确认方案中的全部不确定项')
        original_day = next(d for d in value['days'] if d['date'] == sim.data['date'])
        replacement = copy.deepcopy(candidate['day'])
        by_id = {s['id']: s for s in replacement['stops']}
        for old in original_day['stops']:
            if old['status'] in ('COMPLETED', 'IN_PROGRESS'):
                new = by_id.get(old['id'])
                if not new or any(old.get(k) != new.get(k) for k in ('status', 'actualStartAt', 'actualEndAt', 'order')):
                    fail(422, '方案不能覆盖实际游览记录')
        value['days'] = [replacement if d['date'] == replacement['date'] else d for d in value['days']]
        validate_formal(value)
        saved, revision = save_trip(db, row, value, body.expectedVersion, user, '采用调整方案：' + candidate['label'], candidate['diff'])
        sim.state, sim.adopted_version, sim.adopted_candidate_id = 'ADOPTED', saved['version'], body.candidateId
        db.commit()
        saved['role'] = 'OWNER'
        return ok({'trip': saved, 'revision': revision_view(revision), 'simulation': {'id': sim.id, 'state': sim.state}})

    @app.get('/api/trips/{trip_id}/revisions')
    def revisions(trip_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        access(db, trip_id, user)
        return ok([revision_view(r) for r in db.scalars(select(Revision).where(Revision.trip_id == trip_id).order_by(Revision.version.desc()))])

    @app.get('/api/trips/{trip_id}/revisions/{revision_id}')
    def revision_detail(trip_id: str, revision_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        access(db, trip_id, user)
        revision = db.get(Revision, revision_id)
        if not revision or revision.trip_id != trip_id:
            fail(404, '版本不存在')
        return ok({'metadata': revision_view(revision), 'snapshot': revision.snapshot})

    @app.post('/api/trips/{trip_id}/revisions/{revision_id}/restore')
    def restore(trip_id: str, revision_id: str, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        row, current = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER'])
        revision = db.get(Revision, revision_id)
        if not revision or revision.trip_id != trip_id:
            fail(404, '版本不存在')
        value = copy.deepcopy(revision.snapshot)
        value.update(id=current['id'], version=current['version'], dataMode=current['dataMode'], demoNow=current.get('demoNow'))
        for old_day in current['days']:
            day = next((d for d in value['days'] if d['date'] == old_day['date']), None)
            if day is None:
                fail(422, '历史版本缺少当前日期，不能恢复')
            by_id = {s['id']: s for s in day['stops']}
            changed_endpoints = set()
            for stop in old_day['stops']:
                if stop['status'] in ('COMPLETED', 'IN_PROGRESS'):
                    if by_id.get(stop['id'], {}).get('place') != stop.get('place'):
                        changed_endpoints.add(stop['id'])
                    if stop['id'] not in by_id:
                        day['stops'].append(copy.deepcopy(stop))
                    else:
                        by_id[stop['id']].clear()
                        by_id[stop['id']].update(copy.deepcopy(stop))
            for stop_id in changed_endpoints:
                invalidate_legs(day, stop_id)
            day['stops'].sort(key=lambda s: s['order'])
            for i, stop in enumerate(day['stops']):
                stop['order'] = i
        validate_formal(value)
        restore_errors = validate_restoration(current, value)
        if restore_errors:
            fail(422, '恢复将产生冲突或缺少核验数据：' + restore_errors[0]['message'])
        return ok(commit_change(db, row, value, body.expectedVersion, user, '基于历史版本恢复未来安排'))

    @app.get('/api/trips/{trip_id}/conditions')
    def get_conditions(trip_id: str, date: date, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        if not any(d['date'] == date.isoformat() for d in value['days']):
            fail(422, '日期不在行程内')
        return ok(trip_conditions(value, date.isoformat()))

    @app.post('/api/trips/{trip_id}/days/{day_date}/travel-times')
    def read_travel_times(trip_id:str,day_date:date,body:schemas.Versioned,user=Depends(current_user),db=Depends(db_dependency)):
        _,value=checked_trip(db,trip_id,user,body.expectedVersion)
        day=next((day for day in value['days'] if day['date']==day_date.isoformat()),None)
        if day is None:fail(404,'所选日期不在行程中','DAY_NOT_FOUND')
        if not limiter.allowed((user.id,'travel-times'),12):fail(429,'交通查询较频繁，请稍后重试')
        db.rollback()
        try:legs=travel_times.for_day(value,day)
        except ValueError as error:fail(422,str(error))
        db.expire_all();checked_trip(db,trip_id,user,body.expectedVersion)
        return ok({'tripId':trip_id,'date':day_date.isoformat(),'baseVersion':body.expectedVersion,'legs':legs})

    @app.post('/api/trips/{trip_id}/days/{day_date}/refresh-routes')
    def refresh_routes(trip_id: str, day_date: date, body: schemas.Versioned, user=Depends(current_user), db=Depends(db_dependency)):
        row, value = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        day = next((d for d in value['days'] if d['date'] == day_date.isoformat()), None)
        if not day:
            fail(422, '日期不在行程内')
        if not os.environ.get('AMAP_WEBSERVICE_KEY'):
            fail(503, '尚未配置高德Web服务Key，保留未知交通信息')
        if not limiter.allowed((user.id, 'route'), 4):
            fail(429, '交通查询较频繁，请稍后重试')
        active = [s for s in day['stops'] if s['status'] != 'SKIPPED']
        if len(active) > 11:
            fail(422, '单次最多查询10段路线，请减少当天活动或分次调整')
        if len(active) < 2:
            fail(422, '至少添加两个活动才能查询交通')
        # Read all state before ending the DB transaction; remote HTTP must not
        # hold SQLite write locks. CAS protects the later persisted refresh.
        db.rollback()
        day['legs'] = travel_times.for_day(value,day,refresh=True)
        row, _ = checked_trip(db, trip_id, user, body.expectedVersion, ['OWNER', 'EDITOR'])
        return ok(commit_change(db, row, value, body.expectedVersion, user, '更新交通路线：高德查询，未知项保留'))

    @app.get('/api/trips/{trip_id}/navigation-link')
    def navigation(trip_id: str, provider: str, stopId: str, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        _, stop = find_stop(value, stopId)
        return ok(providers.navigation_link(stop.get('place') or {}, provider, value['dataMode'] == 'DEMO'))

    def ticket_view(asset):
        return {'id': asset.id, 'name': asset.name, 'contentType': asset.content_type, 'size': asset.size, 'url': f'/api/tickets/{asset.id}/file'}

    @app.get('/api/trips/{trip_id}/stops/{stop_id}/ticket')
    def ticket_info(trip_id: str, stop_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        find_stop(value, stop_id)
        asset = db.scalar(select(TicketAsset).where(TicketAsset.trip_id == trip_id, TicketAsset.stop_id == trip_id + ':' + stop_id).order_by(TicketAsset.created_at.desc()))
        return ok(ticket_view(asset) if asset else None)

    @app.post('/api/trips/{trip_id}/stops/{stop_id}/ticket')
    async def upload_ticket(trip_id: str, stop_id: str, file: UploadFile = File(...), user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user, roles=['OWNER', 'EDITOR'])
        find_stop(value, stop_id)
        raw = await file.read(5 * 1024 * 1024 + 1)
        await file.close()
        if not raw or len(raw) > 5 * 1024 * 1024:
            fail(422, '文件应不大于5MB且不能为空')
        formats = [('image/png', '.png', raw.startswith(b'\x89PNG\r\n\x1a\n')), ('image/jpeg', '.jpg', raw.startswith(b'\xff\xd8\xff')), ('application/pdf', '.pdf', raw.startswith(b'%PDF-'))]
        selected = next((fmt for fmt in formats if fmt[2]), None)
        original_name = Path((file.filename or 'ticket').replace('\\', '/')).name[:150]
        extension = Path(original_name).suffix.lower()
        if not selected or file.content_type != selected[0] or extension not in ({'.jpg', '.jpeg'} if selected[0] == 'image/jpeg' else {selected[1]}):
            fail(422, '文件内容、扩展名和类型不一致，仅支持PNG、JPEG和PDF')
        asset = TicketAsset(id=ident(), trip_id=trip_id, stop_id=trip_id + ':' + stop_id, user_id=user.id,
                            name=original_name, storage_name=ident() + selected[1], content_type=selected[0], size=len(raw))
        path = uploads_dir / asset.storage_name
        path.write_bytes(raw)
        try:
            db.add(asset)
            db.commit()
        except Exception:
            path.unlink(missing_ok=True)
            raise
        return ok(ticket_view(asset))

    @app.get('/api/tickets/{asset_id}/file')
    def download_ticket(asset_id: str, user=Depends(current_user), db=Depends(db_dependency)):
        asset = db.get(TicketAsset, asset_id)
        if not asset:
            fail(404, '凭证不存在')
        access(db, asset.trip_id, user)
        path = (uploads_dir / asset.storage_name).resolve()
        if path.parent != uploads_dir or not path.is_file():
            fail(404, '凭证文件不存在')
        return FileResponse(path, media_type=asset.content_type, filename=asset.name,
                            headers={'Cache-Control': 'no-store', 'Content-Security-Policy': "sandbox; default-src 'none'"})

    @app.get('/api/trips/{trip_id}/export')
    def export(trip_id: str, format: Literal['text', 'ics'] = 'text', date: date | None = None, user=Depends(current_user), db=Depends(db_dependency)):
        _, value = checked_trip(db, trip_id, user)
        if format == 'ics':
            day_filter = date.isoformat() if date else None
            if day_filter and not any(d['date'] == day_filter for d in value['days']):
                fail(404, '所选日期不在行程中', 'DAY_NOT_FOUND')
            ics_body = export_trip_ics(value, day_date=day_filter)
            safe_id = ''.join(ch for ch in trip_id[:8] if ch.isalnum() or ch in ('-', '_')) or 'trip'
            filename = f'suixing-{safe_id}{"-" + day_filter if day_filter else ""}.ics'
            return Response(content=ics_body.encode('utf-8'), media_type='text/calendar; charset=utf-8',
                            headers={'Content-Disposition': f'attachment; filename="{filename}"', 'Cache-Control': 'no-store'})
        lines = [value['title'], f"{value['city']} · {value['timezone']} · {value['displayLabel']}"]
        if value['dataMode'] == 'DEMO':
            lines.append('【虚构演示数据，不用于真实导航或票务】')
        for day in value['days']:
            lines.append('\n' + day['date'])
            for stop in day['stops']:
                start = datetime.fromisoformat(stop['plannedStartAt'].replace('Z', '+00:00')).astimezone(SHANGHAI).strftime('%H:%M')
                lines.append(f"{start} {stop['title']} [{stop['status']}]{' · 时间锁定' if stop['timeLocked'] else ''}")
        return ok({'text': '\n'.join(lines)})

    install_hero_api(app, current_user, checked_trip, db_dependency, limiter, hero_images)
    install_time_preview_api(app, current_user, checked_trip, db_dependency, limiter, weather_search, place_photos)
    install_introduction_api(app, current_user, checked_trip, db_dependency, limiter, place_introductions)
    install_place_photo_api(app, current_user, checked_trip, db_dependency, limiter, place_photos)
    install_maps_api(app, current_user, limiter, proxy_transport=map_proxy_transport)
    frontend = ROOT / 'frontend'
    @app.get('/', include_in_schema=False)
    def index():
        return FileResponse(frontend / 'index.html', headers={'Cache-Control': 'no-cache'})
    @app.get('/index.html', include_in_schema=False)
    def html_index():
        return FileResponse(frontend / 'index.html', headers={'Cache-Control': 'no-cache'})
    @app.get('/admin/users', include_in_schema=False)
    def admin_users_page():
        return FileResponse(frontend / 'admin-users.html', headers={'Cache-Control': 'no-store'})
    if (frontend / 'js').exists():
        app.mount('/js', StaticFiles(directory=frontend / 'js'), name='javascript')
    @app.get('/integration.css', include_in_schema=False)
    def integration_css():
        return FileResponse(frontend / 'integration.css')
    return app
