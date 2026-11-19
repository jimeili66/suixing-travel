from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError, InvalidHashError

PASSWORDS = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=2)


def hash_password(password):
    return PASSWORDS.hash(password)


def verify_password(password, encoded):
    try:
        return PASSWORDS.verify(encoded, password)
    except (VerificationError, InvalidHashError):
        return False


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(user_id):
    from .database import LoginSession
    token = secrets.token_urlsafe(32)
    expiry = datetime.now(timezone.utc) + timedelta(days=7)
    return token, LoginSession(token_hash=hash_token(token), user_id=user_id,
                               csrf=secrets.token_urlsafe(32), expires_at=expiry.isoformat().replace('+00:00', 'Z'))


def valid_expiry(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00')) > datetime.now(timezone.utc)


class Limiter:
    def __init__(self):
        self.entries = defaultdict(deque)
        self.lock = threading.Lock()

    def allowed(self, key, limit, seconds=60):
        now = time.monotonic()
        with self.lock:
            events = self.entries[key]
            while events and events[0] <= now - seconds:
                events.popleft()
            if len(events) >= limit:
                return False
            events.append(now)
            if len(self.entries) > 5000:
                self.entries = defaultdict(deque, {k: v for k, v in self.entries.items() if v and v[-1] > now - seconds})
            return True
