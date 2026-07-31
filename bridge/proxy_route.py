from __future__ import annotations

from collections import deque
from contextlib import contextmanager
from dataclasses import dataclass
import json
import re
import threading
import time
import urllib.error
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from bridge.concurrency import failure_details


CHATGPT_DELAY_URL = (
    "https://chatgpt.com/backend-api/codex/images/generations"
)
COMPOSITE_PROXY_TYPES = {
    "Selector",
    "URLTest",
    "Fallback",
    "LoadBalance",
}
ROUTE_FAILURE_STATUSES = {502, 503, 504}
NON_ROUTE_FAILURE_STATUSES = {400, 401, 403, 429}
ROUTE_FAILURE_MARKERS = (
    "unexpected eof",
    "timed out",
    "timeout",
    "remote end closed",
    "connection reset",
)
AI_SELECTOR_PATTERN = re.compile(
    r"(?<![A-Za-z0-9])ai(?![A-Za-z0-9])",
    re.ASCII | re.IGNORECASE,
)


@dataclass(frozen=True)
class RouteSnapshot:
    group: str
    current: str
    candidates: tuple[str, ...]


def _urllib_transport(method, url, headers, body, timeout):
    request = Request(
        url,
        data=body,
        headers=headers,
        method=method,
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


class MihomoController:
    def __init__(
        self,
        base_url,
        secret,
        timeout=10,
        transport=None,
    ):
        self.base_url = base_url.rstrip("/")
        self._secret = secret
        self.timeout = timeout
        self._transport = transport or _urllib_transport

    def _request(self, method, path, body=None):
        headers = {
            "Authorization": f"Bearer {self._secret}",
        }
        if body is not None:
            headers["Content-Type"] = "application/json"

        transport_error = None
        try:
            result = self._transport(
                method,
                f"{self.base_url}{path}",
                headers,
                body,
                self.timeout,
            )
        except Exception as error:
            transport_error = type(error).__name__
        if transport_error is not None:
            raise RuntimeError(
                f"Mihomo controller request failed ({transport_error})"
            )

        status, raw = result
        if type(status) is not int:
            raise RuntimeError(
                "Mihomo controller returned an invalid HTTP status"
            )
        if status not in (200, 204):
            raise RuntimeError(f"Mihomo controller HTTP {status}")
        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except (AttributeError, UnicodeDecodeError, json.JSONDecodeError):
            raise RuntimeError("Mihomo controller returned invalid JSON") from None

    def snapshot(self):
        proxies = self._request("GET", "/proxies")["proxies"]
        selectors = [
            (name, details)
            for name, details in proxies.items()
            if details.get("type") == "Selector"
            and AI_SELECTOR_PATTERN.search(name)
        ]
        if len(selectors) != 1:
            raise RuntimeError(
                "Mihomo AI selector was not uniquely identified"
            )

        group, details = selectors[0]
        candidates = tuple(
            node
            for node in details.get("all", ())
            if node in proxies
            and proxies[node].get("type") not in COMPOSITE_PROXY_TYPES
        )
        return RouteSnapshot(
            group=group,
            current=details["now"],
            candidates=candidates,
        )

    def delay(self, node):
        query = urlencode(
            {
                "timeout": 10000,
                "url": CHATGPT_DELAY_URL,
            }
        )
        result = self._request(
            "GET",
            f"/proxies/{quote(node, safe='')}/delay?{query}",
        )
        return int(result["delay"])

    def select(self, group, node):
        body = json.dumps(
            {"name": node},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        self._request(
            "PUT",
            f"/proxies/{quote(group, safe='')}",
            body,
        )


def is_route_failure(error):
    status, kind = failure_details(error)
    raw_status = getattr(error, "status", None) or getattr(
        error,
        "code",
        None,
    )
    try:
        explicit_status = int(raw_status)
    except (TypeError, ValueError):
        explicit_status = None
    if explicit_status is not None and 100 <= explicit_status <= 599:
        status = explicit_status
    if status in ROUTE_FAILURE_STATUSES:
        return True
    if status in NON_ROUTE_FAILURE_STATUSES:
        return False
    message = str(error).casefold()
    return kind == "upstream" and any(
        marker in message for marker in ROUTE_FAILURE_MARKERS
    )


class ImageRouteFailover:
    def __init__(
        self,
        controller,
        probe,
        now=time.time,
        failure_window=300,
        cooldown=1800,
        max_candidates=3,
    ):
        self.controller = controller
        self.probe = probe
        self.now = now
        self.failure_window = failure_window
        self.cooldown = cooldown
        self.max_candidates = max_candidates
        self.current_node = self.controller.snapshot().current
        self.blocked = False
        self._failures = deque()
        self._cooldowns = {}
        self._lock = threading.Lock()
        self._recovering = threading.Event()

    @property
    def recovering(self):
        return self._recovering.is_set()

    @contextmanager
    def claim_guard(self):
        with self._lock:
            yield not self._recovering.is_set() and not self.blocked

    def record_failure(self, error):
        if not is_route_failure(error):
            return False

        with self._lock:
            now = self.now()
            cutoff = now - self.failure_window
            while self._failures and self._failures[0] < cutoff:
                self._failures.popleft()
            self._failures.append(now)
            if len(self._failures) < 2:
                return False

            self._failures.clear()
            self._recovering.set()
            try:
                return self._recover(now)
            finally:
                self._recovering.clear()

    def _recover(self, now):
        self.blocked = True
        try:
            snapshot = self.controller.snapshot()
            self.current_node = snapshot.current
        except Exception:
            self.current_node = None
            return False
        available = [
            node
            for node in snapshot.candidates
            if node != snapshot.current
            and self._cooldowns.get(node, 0) <= now
        ]

        measured = []
        for node in available:
            try:
                measured.append((self.controller.delay(node), node))
            except Exception:
                self._cooldowns[node] = now + self.cooldown

        attempted = 0
        for _, node in sorted(measured):
            if attempted >= self.max_candidates:
                break
            attempted += 1
            try:
                self.controller.select(snapshot.group, node)
            except Exception:
                self._cooldowns[node] = now + self.cooldown
                self.current_node = None
                self._restore_original(snapshot, now)
                return False
            self.current_node = node
            try:
                succeeded = self.probe(node)
            except Exception:
                succeeded = False
            if succeeded:
                self.current_node = node
                self.blocked = False
                return True
            self._cooldowns[node] = now + self.cooldown

        if attempted:
            self._restore_original(snapshot, now)
        return False

    def _restore_original(self, snapshot, now):
        try:
            self.controller.select(snapshot.group, snapshot.current)
        except Exception:
            self.current_node = None
            return False
        self.current_node = snapshot.current
        self._cooldowns[snapshot.current] = now + self.cooldown
        return True
