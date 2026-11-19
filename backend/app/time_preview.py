"""Read-only projections of the plan at a selected Shanghai date/time."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone

from fastapi import Depends
from pydantic import field_validator

from .deepseek import GuideError
from .planner import build_dashboard
from .schemas import Versioned
from .store import fail

SHANGHAI=timezone(timedelta(hours=8))


class TimePreviewRequest(Versioned):
    at: datetime

    @field_validator('at')
    @classmethod
    def aware_time(cls,value):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError('请选择带时区的日期和时间')
        return value


def unknown_conditions(city,date,notice='未查找到天气'):
    return {'weather':{'city':city,'date':date,'status':'UNAVAILABLE','sourceType':'UNKNOWN',
                       'temperatureC':None,'description':None,'notice':notice,'appliesToItineraryDate':True},
            'crowd':{'value':None,'sourceType':'UNKNOWN','status':'UNAVAILABLE'},'warnings':[]}


def selected_day(trip,at):
    if at.tzinfo is None or at.utcoffset() is None:
        raise ValueError('模拟时间必须带时区')
    date=at.astimezone(SHANGHAI).date().isoformat()
    if not any(day['date']==date for day in trip['days']):
        raise ValueError('模拟日期须在当前行程日期范围内')
    return date


def preview_dashboard(trip,at):
    date=selected_day(trip,at)
    projected=deepcopy(trip)
    day=next(day for day in projected['days'] if day['date']==date)
    for stop in day['stops']:
        if stop['status']=='SKIPPED':
            continue
        start=datetime.fromisoformat(stop['plannedStartAt'].replace('Z','+00:00'))
        end=datetime.fromisoformat(stop['plannedEndAt'].replace('Z','+00:00'))
        stop['status']='COMPLETED' if at>=end else 'IN_PROGRESS' if at>=start else 'PLANNED'
        # Preview is based on the plan, never relabel recorded actual facts.
        stop.update(actualStartAt=None,actualEndAt=None,forecastEndAt=None)
    if projected.get('dataMode')=='DEMO':
        projected['demoNow']=at.isoformat()
    result=build_dashboard(projected,date,now=at,conditions=unknown_conditions(trip['city'],date))
    active=[stop for stop in result['stops'] if stop['status']!='SKIPPED']
    phase=('EMPTY' if not active else 'ACTIVE' if result['current'] else 'FINISHED' if not result['next'] else
           'BEFORE_START' if not any(stop['status']=='COMPLETED' for stop in active) else 'BETWEEN_STOPS')
    result['preview']={'mode':'TIME_PREVIEW','at':at.astimezone(SHANGHAI).isoformat(timespec='seconds'),
                       'date':date,'phase':phase,'basis':'PLANNED'}
    return result


def install_time_preview_api(app,current_user,checked_trip,db_dependency,limiter,weather_search,place_photos):
    def checked_preview(db,trip_id,user,body):
        _,trip=checked_trip(db,trip_id,user,body.expectedVersion)
        try:
            date=selected_day(trip,body.at)
        except ValueError as error:
            fail(422,str(error),'INVALID_PREVIEW_TIME')
        return trip,date

    @app.post('/api/trips/{trip_id}/time-preview')
    def preview(trip_id:str,body:TimePreviewRequest,user=Depends(current_user),db=Depends(db_dependency)):
        trip,_=checked_preview(db,trip_id,user,body)
        return {'data':place_photos.attach_saved(preview_dashboard(trip,body.at))}

    @app.post('/api/trips/{trip_id}/time-preview/weather')
    def weather(trip_id:str,body:TimePreviewRequest,user=Depends(current_user),db=Depends(db_dependency)):
        trip,date=checked_preview(db,trip_id,user,body)
        if not limiter.allowed((user.id,'time-preview-weather'),4):
            fail(429,'模拟天气每分钟最多查询4次，请稍后重试。','PREVIEW_WEATHER_RATE_LIMITED')
        db.rollback()
        try:
            forecast=weather_search.search(trip['city'],target_date=date,forecast_only=True)
            # An observation or another day's forecast must never enter preview.
            if forecast.get('date')!=date or forecast.get('conditionType')!='FORECAST':
                result=unknown_conditions(trip['city'],date)
            else:
                forecast={**forecast,'appliesToItineraryDate':True,'temporalBasis':'DAILY_FORECAST',
                          'notice':'所选日期的日预报，用于行程参考；不是所选时刻的逐小时实况。'}
                result={'weather':forecast,'crowd':{'value':None,'sourceType':'UNKNOWN','status':'UNAVAILABLE'},'warnings':[]}
        except GuideError as error:
            result=unknown_conditions(trip['city'],date,error.message)
        db.expire_all()
        checked_trip(db,trip_id,user,body.expectedVersion)
        return {'data':result}
