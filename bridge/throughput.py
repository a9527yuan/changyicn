from collections import deque
import threading


class ThroughputTracker:
    def __init__(self, limit=10, target_seconds=60):
        self.limit = limit
        self.target_seconds = target_seconds
        self._successes = deque(maxlen=limit)
        self._api_calls = deque(maxlen=50)
        self._lock = threading.Lock()

    def record_api_call(self, event):
        safe = {
            key: event.get(key)
            for key in (
                "endpoint",
                "startedAt",
                "completedAt",
                "succeeded",
                "node",
            )
        }
        safe["durationSeconds"] = max(
            0,
            safe["completedAt"] - safe["startedAt"],
        )
        with self._lock:
            self._api_calls.append(safe)
        return self.snapshot()

    def record_success(self, step_id, node, started_at, completed_at):
        success = {
            "stepId": step_id,
            "node": node,
            "startedAt": started_at,
            "completedAt": completed_at,
            "durationSeconds": max(0, completed_at - started_at),
        }
        with self._lock:
            ordered = sorted(
                [*self._successes, success],
                key=lambda item: (
                    item["completedAt"],
                    str(item["stepId"]),
                ),
            )
            retained = ordered[-self.limit :] if self.limit else []
            self._successes.clear()
            self._successes.extend(retained)
        return self.snapshot()

    def snapshot(self):
        with self._lock:
            successes = list(self._successes)
            api_calls = list(self._api_calls)

        interval = None
        if len(successes) >= 2:
            interval = max(
                0,
                (
                    successes[-1]["completedAt"]
                    - successes[0]["completedAt"]
                )
                / (len(successes) - 1),
            )
        measured = len(successes) == self.limit
        return {
            "sampleSize": len(successes),
            "targetMeasured": measured,
            "averageCompletionIntervalSeconds": interval,
            "targetMet": (
                measured
                and interval is not None
                and interval <= self.target_seconds
            ),
            "node": successes[-1]["node"] if successes else None,
            "lastApiDurationSeconds": (
                api_calls[-1]["durationSeconds"] if api_calls else None
            ),
        }
