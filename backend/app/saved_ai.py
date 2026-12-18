"""Private persisted AI results; reads never call a model or change a trip."""
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime,timedelta,timezone
from hashlib import sha256
import json
import logging
from pathlib import Path
from threading import Event, RLock
from uuid import uuid4

POLICY='saved-ai-v1'


class GenerationFlight:
    def __init__(self,epoch):
        self.epoch=epoch
        self.done=Event()
        self.cancelled=Event()
        self.result=None
        self.error=None


class SavedAI:
    def __init__(self,directory,clock=None):
        self.root=Path(directory).resolve()
        self.root.mkdir(parents=True,exist_ok=True)
        self.clock=clock or (lambda:datetime.now(timezone.utc))
        self._files=RLock()
        self._locks={}
        self._epochs={}
        self._active={}

    def _path(self,key):
        digest=sha256(json.dumps([POLICY,*key],ensure_ascii=False).encode('utf-8')).hexdigest()
        return self.root/(digest+'.json')

    @contextmanager
    def locked(self,key):
        with self._files:
            item=self._locks.setdefault(key,[RLock(),0]);item[1]+=1
        try:
            with item[0]:yield
        finally:
            with self._files:
                item[1]-=1
                if not item[1]:self._locks.pop(key,None)

    @staticmethod
    def matches(key,result):
        return (isinstance(result,dict) and result.get('tripId')==key[0] and result.get('date')==key[1]
                and result.get('baseVersion')==key[2])

    def get(self,key):
        with self._files:
            try:
                path=self._path(key)
                if path.stat().st_size>1000000:return None
                record=json.loads(path.read_text(encoding='utf-8'))
                if record['policy']!=POLICY or record['key']!=list(key) or not self.matches(key,record['result']):return None
                saved=datetime.fromisoformat(record['savedAt'])
                now=self.clock()
                if now<saved:return None
                result=deepcopy(record['result'])
                weather_time=(result.get('weather') or {}).get('fetchedAt') or result.get('generatedAt') or record['savedAt']
                try:
                    weather_age=now-datetime.fromisoformat(weather_time.replace('Z','+00:00'))
                except (ValueError,TypeError):weather_age=timedelta(days=1)
                if not timedelta(0)<=weather_age<timedelta(minutes=10):
                    result.update(weather=None,weatherAdvice='',weatherInvalidated=True)
                result.update(cached=True,saved=True,savedAt=record['savedAt'])
                return result
            except (OSError,ValueError,KeyError,TypeError,AttributeError):return None

    def put(self,key,result):
        if not self.matches(key,result):raise ValueError('AI result identity mismatch')
        value=deepcopy(result)
        value.pop('cached',None)
        record={'policy':POLICY,'key':list(key),'savedAt':self.clock().isoformat(),'result':value}
        content=json.dumps(record,ensure_ascii=False)
        if len(content.encode('utf-8'))>1000000:raise ValueError('AI result too large')
        with self._files:
            temporary=self.root/(uuid4().hex+'.tmp')
            try:
                temporary.write_text(content,encoding='utf-8')
                temporary.replace(self._path(key))
            except OSError:
                logging.getLogger(__name__).warning('Unable to persist AI cache', exc_info=True)
                # A proposal is already committed in the database at this point.
                return {**deepcopy(result),'cached':False,'saved':bool(result.get('proposalId'))}
            finally:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    logging.getLogger(__name__).warning('Unable to clean temporary cache file')
        return {**deepcopy(result),'cached':False,'saved':True,'savedAt':record['savedAt']}

    def discard(self,key):
        with self._files:
            flight=self._active.pop(key,None)
            if flight is not None:
                flight.cancelled.set()
                flight.done.set()
            self._epochs[key]=self._epochs.get(key,0)+1
            self._path(key).unlink(missing_ok=True)

    def acquire_flight(self,key,*,supersede=False):
        with self._files:
            existing=self._active.get(key)
            if supersede and existing is not None:
                existing.cancelled.set()
                self._active.pop(key,None)
                self._epochs[key]=max(self._epochs.get(key,0),existing.epoch)+1
                existing.done.set()
                existing=None
            if existing is not None and not existing.cancelled.is_set():
                return 'wait',existing
            epoch=self._epochs.get(key,0)+1
            self._epochs[key]=epoch
            flight=GenerationFlight(epoch)
            self._active[key]=flight
            return 'owner',flight

    def cancel_flight(self,key,flight):
        with self._files:
            flight.cancelled.set()
            if self._active.get(key) is flight:
                self._active.pop(key,None)
                self._epochs[key]=max(self._epochs.get(key,0),flight.epoch)+1
            flight.done.set()

    def finish_flight_cached(self,key,flight,result):
        with self._files:
            if not flight.cancelled.is_set() and self._active.get(key) is flight:
                flight.result=deepcopy(result)
                self._active.pop(key,None)
            flight.done.set()

    def commit_flight(self,key,flight,result,persist_fn=None):
        with self._files:
            if flight.cancelled.is_set() or self._epochs.get(key)!=flight.epoch or self._active.get(key) is not flight:
                flight.done.set()
                return None
            if persist_fn is not None:
                result=persist_fn(result)
            stored=self.put(key,result)
            flight.result=deepcopy(stored)
            self._active.pop(key,None)
            flight.done.set()
            return stored

    def fail_flight(self,key,flight,error=None):
        with self._files:
            if not flight.cancelled.is_set():
                flight.error=error
            if self._active.get(key) is flight:
                self._active.pop(key,None)
            flight.done.set()
