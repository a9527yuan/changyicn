from contextlib import nullcontext
from dataclasses import dataclass
import queue
import threading
import time



@dataclass(frozen=True)
class WorkerOutcome:
    step_id: str
    error: BaseException | None


class BridgeScheduler:
    def __init__(
        self,
        coordinator,
        worker_factory,
        controller,
        model,
        process,
        sleep=time.sleep,
        thread_factory=threading.Thread,
        on_failure=None,
        claim_gate=None,
    ):
        self.coordinator = coordinator
        self.worker_factory = worker_factory
        self.controller = controller
        self.model = model
        self.process = process
        self.sleep = sleep
        self.thread_factory = thread_factory
        self.on_failure = on_failure if on_failure is not None else (lambda error: None)
        self.claim_gate = claim_gate or (lambda: nullcontext(True))
        self._outcomes = queue.SimpleQueue()
        self._in_flight = {}
        self._claiming = True

    @property
    def active_workers(self):
        return len(self._in_flight)

    def tick(self):
        self._drain_outcomes()
        while self._claiming and self.active_workers < self.controller.capacity:
            with self.claim_gate() as claim_allowed:
                if not claim_allowed:
                    break
                step = self.coordinator.claim()
            if step is None:
                break
            step_id = self._step_id(step)
            if step_id in self._in_flight:
                break
            try:
                thread = self.thread_factory(
                    target=self._run_worker,
                    args=(step_id, step),
                    daemon=True,
                    name=f"bridge-worker-{step_id}",
                )
                self._in_flight[step_id] = thread
                thread.start()
            except Exception as exc:
                self._in_flight.pop(step_id, None)
                self._record_failure(exc, quality=False)
                break

    def stop_claiming(self):
        self._claiming = False

    def close(self, grace_seconds=10):
        self.stop_claiming()
        deadline = time.monotonic() + max(0, grace_seconds)
        while True:
            self._drain_outcomes()
            if not self._in_flight:
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self._drain_outcomes()
                return
            self.sleep(min(0.05, remaining))

    def _run_worker(self, step_id, step):
        error = None
        try:
            self.process(self.worker_factory(), step, self.model)
        except BaseException as exc:
            error = exc
        finally:
            self._outcomes.put(WorkerOutcome(step_id, error))

    def _drain_outcomes(self):
        while True:
            try:
                outcome = self._outcomes.get_nowait()
            except queue.Empty:
                return
            self._in_flight.pop(outcome.step_id, None)
            if outcome.error is None:
                self.controller.record_success()
            else:
                self._record_failure(outcome.error)

    def _record_failure(self, error, *, quality=True):
        try:
            self.controller.record_failure(error, quality=quality)
        finally:
            self.on_failure(error)

    @staticmethod
    def _step_id(step):
        if isinstance(step, dict):
            return str(step["id"])
        return str(step.id)
