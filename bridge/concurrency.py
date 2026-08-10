from collections import deque
from datetime import datetime, timezone
import http.client
import re
import time
import urllib.error


AUTH_STATUSES = {401, 403}
TRANSIENT_STATUSES = {408, 429, 500, 502, 503, 504}
AUTH_KINDS = {"authentication", "auth"}
TRANSIENT_KINDS = {"upstream", "rate_limit"}

_HTTP_STATUS_PATTERN = re.compile(
    r"\bHTTP\s+([1-5][0-9]{2})\b",
    re.IGNORECASE,
)


def failure_details(error):
    raw_status = getattr(error, "status", None) or getattr(error, "code", None)
    try:
        parsed_status = int(raw_status)
    except (TypeError, ValueError):
        parsed_status = None
    status = parsed_status if parsed_status is not None and 100 <= parsed_status <= 599 else None

    raw_kind = getattr(error, "error_kind", None)
    kind = str(raw_kind).lower() if raw_kind is not None else None

    if kind in AUTH_KINDS:
        return status, "authentication"
    if kind == "rate_limit":
        return status, "rate_limit"
    if status in AUTH_STATUSES:
        return status, "authentication"
    if status == 429:
        return status, "rate_limit"
    if status in TRANSIENT_STATUSES:
        return status, "upstream"
    if kind == "upstream":
        return status, "upstream"

    if isinstance(error, urllib.error.HTTPError):
        return status, None
    if isinstance(
        error,
        (
            TimeoutError,
            ConnectionError,
            http.client.RemoteDisconnected,
            urllib.error.URLError,
        ),
    ):
        return None, "upstream"

    message = str(error)
    status_match = _HTTP_STATUS_PATTERN.search(message)
    if status_match:
        matched_status = int(status_match.group(1))
        if matched_status in AUTH_STATUSES:
            return matched_status, "authentication"
        if matched_status == 429:
            return matched_status, "rate_limit"
        if matched_status in TRANSIENT_STATUSES:
            return matched_status, "upstream"
        return matched_status, None

    lowered_message = message.lower()
    if "unexpected eof" in lowered_message or "remote end closed" in lowered_message:
        return None, "upstream"

    return status, None


class AdaptiveConcurrencyController:
    def __init__(self, max_workers=2, *, adaptive=True, now=None):
        if type(max_workers) is not int or max_workers not in (1, 2, 3):
            raise ValueError("max_workers must be 1, 2, or 3")

        self.max_workers = max_workers
        self.adaptive = adaptive
        self._now = now or time.time
        self._auth_blocked = False
        self._protected_capacity = max_workers
        self._degraded_until = None
        self._degrade_reason = None
        self._recovery_successes = 0
        self._recent_transients = deque()

    @property
    def capacity(self):
        if self._auth_blocked:
            return 0
        if not self.adaptive:
            return self.max_workers
        return self._protected_capacity

    def record_failure(self, error, *, quality=True):
        status, kind = failure_details(error)
        if status in AUTH_STATUSES or kind == "authentication":
            self._auth_blocked = True
            return

        if not quality:
            return
        if status not in TRANSIENT_STATUSES and kind not in TRANSIENT_KINDS:
            return
        if self.max_workers == 1 or not self.adaptive:
            return

        now = self._now()
        cutoff = now - 600
        while self._recent_transients and self._recent_transients[0] < cutoff:
            self._recent_transients.popleft()
        self._recent_transients.append(now)

        is_rate_limit = status == 429 or kind == "rate_limit"
        should_degrade = (
            is_rate_limit
            or self._degraded_until is not None
            or len(self._recent_transients) >= 2
        )
        if should_degrade:
            self._protected_capacity = max(1, self._protected_capacity - 1)
            self._degraded_until = now + 300
            self._degrade_reason = "rate_limit" if is_rate_limit else "upstream"
            self._recovery_successes = 0

    def record_success(self):
        if self._degraded_until is None or self._now() < self._degraded_until:
            return

        self._recovery_successes += 1
        if self._recovery_successes < 5:
            return

        self._protected_capacity = min(self.max_workers, self._protected_capacity + 1)
        self._recovery_successes = 0
        self._recent_transients.clear()
        if self._protected_capacity == self.max_workers:
            self._degraded_until = None
            self._degrade_reason = None
        else:
            self._degraded_until = self._now() + 300

    def clear_auth_block(self):
        self._auth_blocked = False

    def snapshot(self, active_workers):
        if type(active_workers) is not int or not 0 <= active_workers <= self.max_workers:
            raise ValueError(
                f"active_workers must be an integer from 0 to {self.max_workers}"
            )

        if self._auth_blocked:
            mode = "auth_blocked"
        elif self._degraded_until is not None:
            mode = (
                "single_protection"
                if self._protected_capacity == 1
                else "dual_protection"
            )
        else:
            mode = {1: "single", 2: "dual", 3: "triple"}[self.max_workers]

        return {
            "mode": mode,
            "maxWorkers": self.max_workers,
            "activeWorkers": active_workers,
            "degradedUntil": self._format_degraded_until(),
            "degradeReason": self._degrade_reason,
            "authBlocked": self._auth_blocked,
        }

    def _format_degraded_until(self):
        if self._degraded_until is None:
            return None
        degraded = datetime.fromtimestamp(self._degraded_until, timezone.utc)
        return degraded.isoformat().replace("+00:00", "Z")
