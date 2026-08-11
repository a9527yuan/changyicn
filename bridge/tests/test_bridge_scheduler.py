import queue
import threading
import time
import unittest

from bridge.concurrency import AdaptiveConcurrencyController
from bridge.proxy_route import ImageRouteFailover, RouteSnapshot
from bridge.scheduler import BridgeScheduler


class FakeCoordinator:
    def __init__(self, steps=()):
        self.steps = queue.Queue()
        for step in steps:
            self.steps.put(step)
        self.claim_calls = 0

    def claim(self):
        self.claim_calls += 1
        try:
            return self.steps.get_nowait()
        except queue.Empty:
            return None


class FakeController:
    def __init__(self, capacity=2):
        self.capacity = capacity
        self.successes = []
        self.failures = []
        self.record_threads = []

    def record_success(self):
        self.record_threads.append(threading.get_ident())
        self.successes.append(True)

    def record_failure(self, error, *, quality=True):
        self.record_threads.append(threading.get_ident())
        self.failures.append(error)
        if quality and getattr(error, "status", None) == 429:
            self.capacity = 1
        elif getattr(error, "status", None) == 401:
            self.capacity = 0


class TaggedError(RuntimeError):
    def __init__(self, status):
        super().__init__(f"HTTP {status}")
        self.status = status


def step(step_id):
    return {"id": step_id}


def wait_for(predicate, timeout=1.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.005)
    raise AssertionError("condition was not reached before timeout")


class BridgeSchedulerTests(unittest.TestCase):
    def make_scheduler(self, steps, process, capacity=2, worker_factory=None):
        coordinator = FakeCoordinator(steps)
        controller = FakeController(capacity)
        factory = worker_factory or (lambda: object())
        scheduler = BridgeScheduler(
            coordinator=coordinator,
            worker_factory=factory,
            controller=controller,
            model="model-a",
            process=process,
            sleep=lambda seconds: time.sleep(min(seconds, 0.005)),
        )
        return scheduler, coordinator, controller

    def test_recovery_winning_claim_gate_blocks_claim_then_reopens_after_success(self):
        probe_entered = threading.Event()
        release_probe = threading.Event()
        claim_gate_entered = threading.Event()
        worker_started = threading.Event()
        release_worker = threading.Event()

        class RouteController:
            def snapshot(self):
                return RouteSnapshot(
                    "AI",
                    "original",
                    ("original", "candidate"),
                )

            def delay(self, node):
                return 1

            def select(self, group, node):
                pass

        def probe(_node):
            probe_entered.set()
            if not release_probe.wait(timeout=2):
                raise AssertionError("test did not release recovery")
            return True

        route = ImageRouteFailover(RouteController(), probe, now=lambda: 1000)
        self.assertFalse(route.record_failure(RuntimeError("unexpected EOF")))
        coordinator = FakeCoordinator([step("one")])
        controller = FakeController(capacity=1)

        def claim_gate():
            claim_gate_entered.set()
            return route.claim_guard()

        def process(_client, _step, _model):
            worker_started.set()
            release_worker.wait(timeout=2)

        scheduler = BridgeScheduler(
            coordinator=coordinator,
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=process,
            claim_gate=claim_gate,
        )
        recovery_result = []
        recovery = threading.Thread(
            target=lambda: recovery_result.append(
                route.record_failure(RuntimeError("unexpected EOF"))
            )
        )
        tick_done = threading.Event()
        tick_errors = []

        def tick():
            try:
                scheduler.tick()
            except BaseException as exc:
                tick_errors.append(exc)
            finally:
                tick_done.set()

        recovery.start()
        self.assertTrue(probe_entered.wait(timeout=2))
        ticker = threading.Thread(target=tick)
        ticker.start()
        try:
            self.assertTrue(claim_gate_entered.wait(timeout=2))
            self.assertEqual(0, coordinator.claim_calls)
            self.assertFalse(tick_done.is_set())

            release_probe.set()
            recovery.join(timeout=2)
            self.assertTrue(worker_started.wait(timeout=2))
            ticker.join(timeout=2)

            self.assertFalse(recovery.is_alive())
            self.assertFalse(ticker.is_alive())
            self.assertEqual([], tick_errors)
            self.assertEqual([True], recovery_result)
            self.assertEqual(1, coordinator.claim_calls)
        finally:
            release_probe.set()
            release_worker.set()
            recovery.join(timeout=2)
            ticker.join(timeout=2)
            scheduler.close(0.2)

    def test_claim_winning_gate_finishes_before_recovery_and_blocks_next_claim(self):
        claim_entered = threading.Event()
        release_claim = threading.Event()
        claim_returned = threading.Event()
        recovery_started = threading.Event()
        probe_entered = threading.Event()
        release_probe = threading.Event()
        next_gate_entered = threading.Event()
        release_workers = threading.Event()
        started_steps = queue.Queue()

        class BlockingFirstCoordinator(FakeCoordinator):
            def claim(self):
                self.claim_calls += 1
                if self.claim_calls == 1:
                    claim_entered.set()
                    if not release_claim.wait(timeout=2):
                        raise AssertionError("test did not release claim")
                    claim_returned.set()
                try:
                    return self.steps.get_nowait()
                except queue.Empty:
                    return None

        class RouteController:
            def snapshot(self):
                return RouteSnapshot(
                    "AI",
                    "original",
                    ("original", "candidate"),
                )

            def delay(self, node):
                return 1

            def select(self, group, node):
                pass

        probe_saw_finished_claim = []

        def probe(_node):
            probe_saw_finished_claim.append(claim_returned.is_set())
            probe_entered.set()
            if not release_probe.wait(timeout=2):
                raise AssertionError("test did not release recovery")
            return True

        route = ImageRouteFailover(RouteController(), probe, now=lambda: 1000)
        self.assertFalse(route.record_failure(RuntimeError("unexpected EOF")))
        coordinator = BlockingFirstCoordinator([step("one"), step("two")])
        controller = FakeController(capacity=1)
        gate_calls = 0
        gate_calls_lock = threading.Lock()

        def claim_gate():
            nonlocal gate_calls
            with gate_calls_lock:
                gate_calls += 1
                if gate_calls == 2:
                    next_gate_entered.set()
            return route.claim_guard()

        def process(_client, claimed_step, _model):
            started_steps.put(claimed_step["id"])
            release_workers.wait(timeout=2)

        scheduler = BridgeScheduler(
            coordinator=coordinator,
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=process,
            claim_gate=claim_gate,
        )
        first_tick = threading.Thread(target=scheduler.tick)
        recovery_result = []

        def recover():
            recovery_started.set()
            recovery_result.append(
                route.record_failure(RuntimeError("unexpected EOF"))
            )

        recovery = threading.Thread(target=recover)
        second_tick = threading.Thread(target=scheduler.tick)

        first_tick.start()
        self.assertTrue(claim_entered.wait(timeout=2))
        recovery.start()
        self.assertTrue(recovery_started.wait(timeout=2))
        release_claim.set()
        self.assertTrue(claim_returned.wait(timeout=2))
        self.assertTrue(probe_entered.wait(timeout=2))
        first_tick.join(timeout=2)
        self.assertEqual("one", started_steps.get(timeout=2))

        controller.capacity = 2
        second_tick.start()
        try:
            self.assertTrue(next_gate_entered.wait(timeout=2))
            self.assertEqual(1, coordinator.claim_calls)
            self.assertTrue(second_tick.is_alive())

            release_probe.set()
            recovery.join(timeout=2)
            second_tick.join(timeout=2)
            self.assertEqual("two", started_steps.get(timeout=2))

            self.assertFalse(recovery.is_alive())
            self.assertFalse(second_tick.is_alive())
            self.assertEqual([True], probe_saw_finished_claim)
            self.assertEqual([True], recovery_result)
            self.assertEqual(2, coordinator.claim_calls)
        finally:
            release_claim.set()
            release_probe.set()
            release_workers.set()
            first_tick.join(timeout=2)
            recovery.join(timeout=2)
            second_tick.join(timeout=2)
            scheduler.close(0.2)

    def test_failed_recovery_keeps_claim_gate_closed(self):
        class RouteController:
            def snapshot(self):
                return RouteSnapshot(
                    "AI",
                    "original",
                    ("original", "candidate"),
                )

            def delay(self, node):
                return 1

            def select(self, group, node):
                pass

        route = ImageRouteFailover(
            RouteController(),
            lambda _node: False,
            now=lambda: 1000,
        )
        route.record_failure(RuntimeError("unexpected EOF"))
        self.assertFalse(route.record_failure(RuntimeError("unexpected EOF")))
        coordinator = FakeCoordinator([step("one")])
        scheduler = BridgeScheduler(
            coordinator=coordinator,
            worker_factory=lambda: object(),
            controller=FakeController(capacity=1),
            model="model-a",
            process=lambda _client, _step, _model: None,
            claim_gate=route.claim_guard,
        )

        scheduler.tick()

        self.assertTrue(route.blocked)
        self.assertEqual(0, coordinator.claim_calls)
        self.assertEqual(0, scheduler.active_workers)

    def test_dual_mode_starts_two_and_does_not_claim_third_while_both_active(self):
        release = threading.Event()
        started = queue.Queue()

        def process(client, claimed_step, model):
            started.put(claimed_step["id"])
            release.wait()

        scheduler, coordinator, _ = self.make_scheduler(
            [step("one"), step("two"), step("three")], process
        )
        try:
            scheduler.tick()
            self.assertEqual({"one", "two"}, {started.get(timeout=1), started.get(timeout=1)})
            scheduler.tick()
            self.assertEqual(2, coordinator.claim_calls)
            self.assertEqual(2, scheduler.active_workers)
        finally:
            release.set()
            scheduler.close(0.2)

    def test_triple_capacity_claims_three_then_refills_only_one_finished_slot(self):
        releases = {
            step_id: threading.Event()
            for step_id in ("one", "two", "three", "four")
        }
        started = queue.Queue()
        start_counts = {}
        start_counts_lock = threading.Lock()

        def process(client, claimed_step, model):
            step_id = claimed_step["id"]
            with start_counts_lock:
                start_counts[step_id] = start_counts.get(step_id, 0) + 1
            started.put(step_id)
            releases[step_id].wait()

        scheduler, coordinator, _ = self.make_scheduler(
            [step("one"), step("two"), step("three"), step("four")],
            process,
            capacity=3,
        )
        try:
            scheduler.tick()

            first_wave = {started.get(timeout=1) for _ in range(3)}
            self.assertEqual({"one", "two", "three"}, first_wave)
            self.assertEqual(3, coordinator.claim_calls)
            self.assertEqual(3, scheduler.active_workers)
            self.assertNotIn("four", start_counts)

            releases["one"].set()
            wait_for(
                lambda: any(
                    not thread.is_alive()
                    for thread in scheduler._in_flight.values()
                )
            )
            scheduler.tick()

            self.assertEqual("four", started.get(timeout=1))
            self.assertEqual(4, coordinator.claim_calls)
            self.assertEqual(3, scheduler.active_workers)
            self.assertEqual(
                {"one": 1, "two": 1, "three": 1, "four": 1},
                start_counts,
            )
            self.assertTrue(started.empty())
        finally:
            for release in releases.values():
                release.set()
            scheduler.close(0.2)

    def test_finished_worker_is_drained_before_one_replacement_is_claimed(self):
        releases = {
            "one": threading.Event(),
            "two": threading.Event(),
            "three": threading.Event(),
        }
        started = queue.Queue()

        def process(client, claimed_step, model):
            step_id = claimed_step["id"]
            started.put(step_id)
            releases[step_id].wait()
            return True

        scheduler, coordinator, controller = self.make_scheduler(
            [step("one"), step("two"), step("three")], process
        )
        try:
            scheduler.tick()
            self.assertEqual({"one", "two"}, {started.get(timeout=1), started.get(timeout=1)})
            releases["one"].set()
            wait_for(lambda: any(not thread.is_alive() for thread in scheduler._in_flight.values()))
            scheduler.tick()
            self.assertEqual("three", started.get(timeout=1))
            self.assertEqual(3, coordinator.claim_calls)
            self.assertEqual(2, scheduler.active_workers)
            self.assertEqual(1, len(controller.successes))
        finally:
            for gate in releases.values():
                gate.set()
            scheduler.close(0.2)

    def test_protection_mode_starts_only_one(self):
        release = threading.Event()
        started = queue.Queue()

        def process(client, claimed_step, model):
            started.put(claimed_step["id"])
            release.wait()

        scheduler, coordinator, _ = self.make_scheduler(
            [step("one"), step("two")], process, capacity=1
        )
        try:
            scheduler.tick()
            self.assertEqual("one", started.get(timeout=1))
            scheduler.tick()
            self.assertEqual(1, coordinator.claim_calls)
            self.assertEqual(1, scheduler.active_workers)
        finally:
            release.set()
            scheduler.close(0.2)

    def test_worker_exception_does_not_stop_other_worker_or_scheduler(self):
        keep_second_active = threading.Event()
        keep_third_active = threading.Event()
        failed = threading.Event()
        started = queue.Queue()

        def process(client, claimed_step, model):
            step_id = claimed_step["id"]
            started.put(step_id)
            if step_id == "one":
                failed.set()
                raise TaggedError(500)
            if step_id == "two":
                keep_second_active.wait()
            else:
                keep_third_active.wait()

        scheduler, _, controller = self.make_scheduler(
            [step("one"), step("two"), step("three")], process
        )
        try:
            scheduler.tick()
            self.assertEqual({"one", "two"}, {started.get(timeout=1), started.get(timeout=1)})
            failed.wait(1)
            wait_for(lambda: scheduler.active_workers == 2)
            scheduler.tick()
            wait_for(lambda: bool(controller.failures))
            self.assertEqual(500, controller.failures[0].status)
            self.assertEqual("three", started.get(timeout=1))
            self.assertEqual(2, scheduler.active_workers)
        finally:
            keep_second_active.set()
            keep_third_active.set()
            scheduler.close(0.2)

    def test_rate_limit_lowers_future_capacity_but_active_peer_may_finish(self):
        second_release = threading.Event()
        third_release = threading.Event()
        first_failed = threading.Event()
        started = queue.Queue()

        def process(client, claimed_step, model):
            step_id = claimed_step["id"]
            started.put(step_id)
            if step_id == "one":
                first_failed.set()
                raise TaggedError(429)
            if step_id == "two":
                second_release.wait()
            else:
                third_release.wait()

        scheduler, coordinator, controller = self.make_scheduler(
            [step("one"), step("two"), step("three")], process
        )
        try:
            scheduler.tick()
            self.assertEqual({"one", "two"}, {started.get(timeout=1), started.get(timeout=1)})
            first_failed.wait(1)
            scheduler.tick()
            self.assertEqual(1, controller.capacity)
            self.assertEqual(2, coordinator.claim_calls)
            self.assertEqual(1, scheduler.active_workers)
            second_release.set()
            wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))
            scheduler.tick()
            self.assertEqual(3, coordinator.claim_calls)
            self.assertEqual(1, scheduler.active_workers)
        finally:
            second_release.set()
            third_release.set()
            scheduler.close(0.2)

    def test_auth_failure_sets_zero_capacity_and_stops_new_claims(self):
        failed = threading.Event()

        def process(client, claimed_step, model):
            failed.set()
            raise TaggedError(401)

        scheduler, coordinator, controller = self.make_scheduler(
            [step("one"), step("two")], process, capacity=1
        )
        try:
            scheduler.tick()
            failed.wait(1)
            scheduler.tick()
            self.assertEqual(0, controller.capacity)
            self.assertEqual(1, coordinator.claim_calls)
            scheduler.tick()
            self.assertEqual(1, coordinator.claim_calls)
        finally:
            scheduler.close(0.2)

    def test_each_work_item_gets_a_fresh_worker_client(self):
        clients = []
        processed = []

        def factory():
            client = object()
            clients.append(client)
            return client

        def process(client, claimed_step, model):
            processed.append((client, claimed_step["id"], model))

        scheduler, coordinator, _ = self.make_scheduler(
            [step("one"), step("two")], process, worker_factory=factory
        )
        scheduler.tick()
        wait_for(lambda: len(processed) == 2)
        scheduler.tick()

        self.assertEqual(2, len(clients))
        self.assertIsNot(clients[0], clients[1])
        self.assertEqual({"one", "two"}, {item[1] for item in processed})
        self.assertTrue(all(item[2] == "model-a" for item in processed))
        self.assertEqual(3, coordinator.claim_calls)

    def test_stop_claiming_prevents_new_work(self):
        scheduler, coordinator, _ = self.make_scheduler(
            [step("one")], lambda client, claimed_step, model: None
        )
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(0, coordinator.claim_calls)
        self.assertEqual(0, scheduler.active_workers)

    def test_close_returns_within_grace_when_daemon_worker_is_blocked(self):
        release = threading.Event()
        started = threading.Event()

        def process(client, claimed_step, model):
            started.set()
            release.wait()

        scheduler, _, _ = self.make_scheduler([step("one")], process)
        scheduler.tick()
        started.wait(1)

        before = time.monotonic()
        scheduler.close(grace_seconds=0.03)
        elapsed = time.monotonic() - before

        self.assertLess(elapsed, 0.2)
        self.assertEqual(1, scheduler.active_workers)
        release.set()

    def test_active_workers_tracks_in_flight_and_outcomes_drain_on_tick_thread(self):
        release = threading.Event()
        worker_done = threading.Event()
        coordinator_thread = threading.get_ident()

        def process(client, claimed_step, model):
            release.wait()
            worker_done.set()
            return True

        scheduler, _, controller = self.make_scheduler([step("one")], process, capacity=1)
        scheduler.tick()
        self.assertEqual(1, scheduler.active_workers)
        release.set()
        worker_done.wait(1)
        wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))

        self.assertEqual([], controller.record_threads)
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(0, scheduler.active_workers)
        self.assertEqual([coordinator_thread], controller.record_threads)


    def test_duplicate_active_step_id_is_not_started_or_overwritten(self):
        release = threading.Event()
        started = queue.Queue()

        def process(client, claimed_step, model):
            started.put(claimed_step["id"])
            release.wait()

        scheduler, coordinator, _ = self.make_scheduler(
            [step("same"), step("same"), step("third")], process
        )
        try:
            scheduler.tick()
            self.assertEqual("same", started.get(timeout=1))
            time.sleep(0.02)
            self.assertEqual(2, coordinator.claim_calls)
            self.assertEqual(1, scheduler.active_workers)
            self.assertTrue(started.empty())
            scheduler.tick()
            self.assertEqual("third", started.get(timeout=1))
            self.assertEqual(2, scheduler.active_workers)
        finally:
            release.set()
            scheduler.close(0.2)

    def test_base_exception_posts_outcome_and_frees_slot(self):
        finished = threading.Event()

        def process(client, claimed_step, model):
            finished.set()
            raise SystemExit("worker stopped")

        scheduler, _, controller = self.make_scheduler([step("one")], process, capacity=1)
        scheduler.tick()
        finished.wait(1)
        wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(0, scheduler.active_workers)
        self.assertIsInstance(controller.failures[0], SystemExit)

    def test_thread_start_failure_removes_phantom_and_stops_claim_loop(self):
        class StartFailure(RuntimeError):
            pass

        class BrokenThread:
            def start(self):
                raise StartFailure("cannot start")

        coordinator = FakeCoordinator([step("one"), step("two")])
        controller = FakeController()
        reported = []
        scheduler = BridgeScheduler(
            coordinator=coordinator,
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: None,
            thread_factory=lambda **kwargs: BrokenThread(),
            on_failure=reported.append,
        )

        scheduler.tick()
        scheduler.close(grace_seconds=0)

        self.assertEqual(1, coordinator.claim_calls)
        self.assertEqual(0, scheduler.active_workers)
        self.assertIsInstance(controller.failures[0], StartFailure)
        self.assertIs(reported[0], controller.failures[0])

    def test_thread_start_transient_is_nonquality_and_does_not_degrade(self):
        class RecordingController(AdaptiveConcurrencyController):
            def __init__(self):
                super().__init__(2)
                self.qualities = []

            def record_failure(self, error, *, quality=True):
                self.qualities.append(quality)
                super().record_failure(error, quality=quality)

        class BrokenThread:
            def start(self):
                raise TaggedError(429)

        controller = RecordingController()
        reported = []
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator([step("one")]),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: None,
            thread_factory=lambda **kwargs: BrokenThread(),
            on_failure=reported.append,
        )

        scheduler.tick()

        self.assertEqual([False], controller.qualities)
        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])
        self.assertEqual(1, len(reported))

    def test_thread_start_auth_is_nonquality_but_still_blocks(self):
        class RecordingController(AdaptiveConcurrencyController):
            def __init__(self):
                super().__init__(2)
                self.qualities = []

            def record_failure(self, error, *, quality=True):
                self.qualities.append(quality)
                super().record_failure(error, quality=quality)

        class BrokenThread:
            def start(self):
                raise TaggedError(401)

        controller = RecordingController()
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator([step("one")]),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: None,
            thread_factory=lambda **kwargs: BrokenThread(),
        )

        scheduler.tick()

        self.assertEqual([False], controller.qualities)
        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_false_and_none_outcomes_do_not_advance_recovery(self):
        now = [0.0]
        controller = AdaptiveConcurrencyController(2, now=lambda: now[0])
        controller.record_failure(TaggedError(429))
        now[0] = 301.0
        results = iter((False, None, False, None, False))
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator(),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: next(results),
        )

        for index in range(5):
            scheduler._run_worker(str(index), step(str(index)))
        scheduler._drain_outcomes()

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(0)["mode"])

    def test_explicit_quality_success_five_times_advances_recovery(self):
        now = [0.0]
        controller = AdaptiveConcurrencyController(2, now=lambda: now[0])
        controller.record_failure(TaggedError(429))
        now[0] = 301.0
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator(),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: True,
        )

        for index in range(5):
            scheduler._run_worker(str(index), step(str(index)))
        scheduler._drain_outcomes()

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_worker_factory_transient_is_nonquality(self):
        controller = AdaptiveConcurrencyController(2)

        def failing_factory():
            raise TaggedError(429)

        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator(),
            worker_factory=failing_factory,
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: True,
        )
        scheduler._run_worker("one", step("one"))
        scheduler._drain_outcomes()

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_worker_factory_auth_is_nonquality_but_still_blocks(self):
        controller = AdaptiveConcurrencyController(2)

        def failing_factory():
            raise TaggedError(401)

        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator(),
            worker_factory=failing_factory,
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: True,
        )
        scheduler._run_worker("one", step("one"))
        scheduler._drain_outcomes()

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_failure_classifier_controls_process_error_quality(self):
        quality_error = TaggedError(429)
        nonquality_error = TaggedError(503)
        errors = iter((nonquality_error, quality_error))
        controller = AdaptiveConcurrencyController(2)
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator(),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: (_ for _ in ()).throw(
                next(errors)
            ),
            is_quality_failure=lambda worker, error: error is quality_error,
        )

        scheduler._run_worker("one", step("one"))
        scheduler._drain_outcomes()
        self.assertEqual(2, controller.capacity)
        scheduler._run_worker("two", step("two"))
        scheduler._drain_outcomes()

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(0)["mode"])

    def test_real_controller_rate_limit_outcome_enters_protection(self):
        controller = AdaptiveConcurrencyController(2)

        def process(client, claimed_step, model):
            raise TaggedError(429)

        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator([step("one")]),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=process,
        )
        scheduler.tick()
        wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(0)["mode"])

    def test_real_controller_auth_outcome_blocks_capacity(self):
        controller = AdaptiveConcurrencyController(2)

        def process(client, claimed_step, model):
            raise TaggedError(401)

        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator([step("one")]),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=process,
        )
        scheduler.tick()
        wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_on_failure_reports_worker_auth_and_remains_optional(self):
        reported = []
        controller = FakeController(capacity=1)
        scheduler = BridgeScheduler(
            coordinator=FakeCoordinator([step("one")]),
            worker_factory=lambda: object(),
            controller=controller,
            model="model-a",
            process=lambda client, claimed_step, model: (_ for _ in ()).throw(
                TaggedError(401)
            ),
            on_failure=reported.append,
        )
        scheduler.tick()
        wait_for(lambda: all(not thread.is_alive() for thread in scheduler._in_flight.values()))
        scheduler.stop_claiming()
        scheduler.tick()

        self.assertEqual(1, len(reported))
        self.assertIs(reported[0], controller.failures[0])

        optional = BridgeScheduler(
            coordinator=FakeCoordinator([step("two")]),
            worker_factory=lambda: object(),
            controller=FakeController(capacity=1),
            model="model-a",
            process=lambda client, claimed_step, model: (_ for _ in ()).throw(
                TaggedError(401)
            ),
        )
        optional.tick()
        wait_for(lambda: all(not thread.is_alive() for thread in optional._in_flight.values()))
        optional.stop_claiming()
        optional.tick()
        self.assertEqual(0, optional.active_workers)

if __name__ == "__main__":
    unittest.main()
