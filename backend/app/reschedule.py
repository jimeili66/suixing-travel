"""Create a future planning copy without rewriting past travel records."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import re

from .database import ident
from .providers import reusable_route

SHANGHAI=timezone(timedelta(hours=8))

def parsed(value):
    return datetime.fromisoformat(value.replace('Z','+00:00'))

def iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')

def future_copy(trip,departure_at,daily_end_time,now=None):
    now=now or datetime.now(timezone.utc)
    if departure_at.tzinfo is None or departure_at.utcoffset() is None:
        raise ValueError('出发时间必须包含时区，请使用北京时间设置。')
    if departure_at<=now:raise ValueError('出发时间已经过去，请选择晚于当前北京时间的时刻。')
    if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d',daily_end_time):raise ValueError('请选择有效的每日结束时间。')
    departure=departure_at.astimezone(SHANGHAI).replace(second=0,microsecond=0)
    if departure<=now:raise ValueError('出发时间必须晚于当前北京时间，请至少选择下一分钟。')
    finish_hour,finish_minute=map(int,daily_end_time.split(':'))
    result=deepcopy(trip);days=sorted(result['days'],key=lambda day:day['date'])
    if not 1<=len(days)<=14:raise ValueError('行程必须包含1至14天。')
    demo=trip.get('dataMode')=='DEMO'
    for index,day in enumerate(days):
        try:
            start=departure+timedelta(days=index)
            end=start.replace(hour=finish_hour,minute=finish_minute)
        except (OverflowError,ValueError) as error:raise ValueError('日期超出支持范围，请重新选择。') from error
        if end<=start:raise ValueError('每日结束时间必须晚于出发时间，且在同一天。')
        shift=start-parsed(day['startAt'])
        day.update(date=start.date().isoformat(),startAt=iso(start),endAt=iso(end))
        if demo:day.update(startLocation=None,endLocation=None)
        for stop in day['stops']:
            for field in ('plannedStartAt','plannedEndAt','arrivalDeadline'):
                if stop.get(field):stop[field]=iso(parsed(stop[field])+shift)
            if parsed(stop['plannedStartAt'])<start or parsed(stop['plannedEndAt'])>end:
                raise ValueError('新的每日时段容纳不下原有景点，请提早出发或延后每日结束时间。')
            stop.update(status='SKIPPED' if stop['status']=='SKIPPED' else 'PLANNED',actualStartAt=None,
                        actualEndAt=None,forecastEndAt=None,paidCents=0,actualCostCents=None,estimatedCostCents=None,ticketState='UNKNOWN')
            place=stop.get('place') or {}
            place['openingWindows']=None
            if demo or stop.get('sourceType')=='MOCK':
                place.update(lat=None,lon=None,coordSystem='GCJ02');stop.update(sourceType='USER',notes='')
        for leg in day['legs']:
            leg.update(estimatedCostCents=None)
            if demo or leg.get('sourceType')=='MOCK' or (leg.get('sourceType')=='PROVIDER' and not reusable_route(leg,now=now)):
                leg.update(durationMinutes=None,distanceMeters=None,walkingMeters=None,sourceType='UNKNOWN',
                           provider=None,fetchedAt=None,polyline=None,bufferMinutes=30)
    result.update(id=ident(),days=days,startDate=days[0]['date'],endDate=days[-1]['date'],
                  status='ACTIVE',version=1,displayLabel='v1',dataMode='LIVE',demoNow=None)
    result.pop('role',None)
    return result
