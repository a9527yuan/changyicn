import base64
from contextlib import contextmanager
import email
import email.policy
import http.client
import inspect
import os
import json
import threading
import unittest
import urllib.error
from email.message import Message
from unittest.mock import patch

from bridge.client import BridgeClient, ImageResultError, UrlTransport, validate_public_https_url
from bridge.concurrency import AdaptiveConcurrencyController, failure_details
from bridge.proxy_route import ImageRouteFailover, RouteSnapshot
from bridge.runner import (
    bounded_int_env,
    process_step,
    run,
    strict_bool_env,
    validate_step,
)

class T:
    def __init__(self, responses): self.responses=list(responses); self.calls=[]
    def request(self, method,url,headers=None,body=None): self.calls.append((method,url,headers or {},body)); return self.responses.pop(0)

class RaisingTransport:
    def __init__(self, error): self.error=error
    def request(self, method,url,headers=None,body=None): raise self.error

class DownloadTransport(T):
    def download_result(self,url,validator,trusted_hosts): return b'not-png'

class RedirectOpener:
    def __init__(self): self.calls=[]
    def open(self,request,timeout=None):
        self.calls.append(request.full_url)
        headers=Message(); headers['Location']='https://evil.example/a.png'
        raise urllib.error.HTTPError(request.full_url,302,'redirect',headers,None)
class QualityTests(unittest.TestCase):
    def test_strict_result_shapes_and_base64(self):
        for raw in [b'[]', b'{}', b'{"data":[]}', b'{"data":[1]}', b'{"data":[{"b64_json":"%%%"}]}', b'{"data":[{"url":1}]}']:
            c=BridgeClient('w','b','a',T([(200,raw,{})]))
            with self.assertRaises(ImageResultError): c.generate('p','m','square')

    def test_bridge_defensively_rejects_non_png_downloader_result(self):
        raw=json.dumps({'data':[{'url':'https://cdn.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',DownloadTransport([(200,raw,{})]),result_url_validator=lambda u:None,trusted_result_hosts=('cdn.example',))
        with self.assertRaisesRegex(ImageResultError,'PNG'): c.generate('p','m','square')

    @patch('bridge.client.urllib.request.build_opener')
    def test_redirect_to_untrusted_host_is_rejected(self,build):
        opener=RedirectOpener(); build.return_value=opener
        with self.assertRaisesRegex(ImageResultError,'trusted'):
            UrlTransport().download_result('https://cdn.example/a.png',lambda u:None,('cdn.example',))
        self.assertEqual(opener.calls,['https://cdn.example/a.png'])
    def test_url_result_requires_image_and_caps_40mib(self):
        result=json.dumps({'data':[{'url':'https://public.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',T([(200,result,{}),(200,b'x',{'Content-Type':'text/plain'})]), result_url_validator=lambda u: None)
        with self.assertRaises(ImageResultError): c.generate('p','m','square')
        c=BridgeClient('w','b','a',T([(200,result,{}),(200,b'x'*(40*1024*1024+1),{'Content-Type':'image/png'})]), result_url_validator=lambda u: None)
        with self.assertRaises(ImageResultError): c.generate('p','m','square')

    @patch('bridge.client.socket.getaddrinfo')
    def test_url_validator_rejects_local_and_private(self, resolve):
        for url in ['http://public.example/a','https://localhost/a','https://127.0.0.1/a','https://[::1]/a']:
            with self.assertRaises(ImageResultError): validate_public_https_url(url)
        resolve.return_value=[(2,1,6,'',('10.0.0.1',443))]
        with self.assertRaises(ImageResultError): validate_public_https_url('https://private.example/a')

    def test_oversized_json_and_decoded_png_are_rejected(self):
        c=BridgeClient('w','b','a',T([(200,b'x'*(60*1024*1024+1),{})]))
        with self.assertRaises(ImageResultError): c.generate('p','m','square')
        huge=b'\x89PNG\r\n\x1a\n'+b'x'*(40*1024*1024)
        raw=json.dumps({'data':[{'b64_json':base64.b64encode(huge).decode()}]}).encode()
        c=BridgeClient('w','b','a',T([(200,raw,{})]))
        with self.assertRaises(ImageResultError): c.generate('p','m','square')

    def test_result_host_must_be_operator_trusted(self):
        raw=json.dumps({'data':[{'url':'https://cdn.example/a.png'}]}).encode()
        c=BridgeClient('w','b','a',T([(200,raw,{})]),result_url_validator=lambda u:None)
        with self.assertRaisesRegex(ImageResultError,'trusted'): c.generate('p','m','square')
        c=BridgeClient('w','b','a',T([(200,raw,{}),(200,b'\x89PNG\r\n\x1a\n',{'Content-Type':'image/png'})]),result_url_validator=lambda u:None,trusted_result_hosts=('example',))
        self.assertTrue(c.generate('p','m','square').startswith(b'\x89PNG'))

    def test_rejects_non_png_result(self):
        raw=json.dumps({'data':[{'b64_json':base64.b64encode(b'jpeg').decode()}]}).encode()
        with self.assertRaisesRegex(ImageResultError,'PNG'): BridgeClient('w','b','a',T([(200,raw,{})])).generate('p','m','square')
    def test_reference_caps_before_transport(self):
        c=BridgeClient('w','b','a',T([]))
        with self.assertRaisesRegex(ImageResultError,'at most 10'): c.edit_images([b'x']*11,'p','m','square')
        with self.assertRaisesRegex(ImageResultError,'60 MiB'): c.edit_images([b'x'*(60*1024*1024+1)],'p','m','square')

    def test_multipart_has_inferred_types_and_order(self):
        enc=base64.b64encode(b'\x89PNG\r\n\x1a\n'+b'ok').decode(); t=T([(200,json.dumps({'data':[{'b64_json':enc}]}).encode(),{})]); c=BridgeClient('w','b','a',t)
        c.edit_images([b'\xff\xd8\xffjpeg',b'RIFFxxxxWEBPdata'], 'p','m','square')
        ct=t.calls[0][2]['Content-Type']; msg=email.message_from_bytes((f'Content-Type: {ct}\r\nMIME-Version: 1.0\r\n\r\n'.encode()+t.calls[0][3]),policy=email.policy.default)
        parts=[p for p in msg.iter_attachments() if p.get_filename()]; self.assertEqual([p.get_content_type() for p in parts],['image/jpeg','image/webp']); self.assertEqual([p.get_payload(decode=True) for p in parts],[b'\xff\xd8\xffjpeg',b'RIFFxxxxWEBPdata'])

    def test_claim_validation_has_no_io(self):
        invalid=[{'id':'x','taskType':'image_generation','prompt':'','model':'m','ratio':'square'}, {'id':'x','taskType':'image_reference_edit','prompt':'p','model':'m','ratio':'source','referenceAssetKeys':[]}, {'id':'x','taskType':'sofa_pipeline','kind':'replace'}]
        for step in invalid:
            with self.assertRaises(ValueError): validate_step(step)

class CumulativeClient:
    def __init__(self): self.calls=[]
    def download_asset(self,key,max_bytes=None):
        self.calls.append((key,max_bytes))
        if key=='a': return b'a'*(40*1024*1024)
        if key=='b': return b'b'*(20*1024*1024+1)
        raise AssertionError('later reference downloaded')
    def fail(self,sid,error): self.calls.append(('fail',sid))

class CumulativeTests(unittest.TestCase):
    def test_runner_stops_reference_download_at_60mib(self):
        c=CumulativeClient()
        with self.assertRaises(ImageResultError): process_step(c,{'id':'r','taskType':'image_reference_edit','prompt':'p','model':'m','ratio':'source','referenceAssetKeys':['a','b','c']},'m')
        self.assertEqual([x[0] for x in c.calls[:2]],['a','b'])
        self.assertNotIn('c',[x[0] for x in c.calls])
class FakeScheduler:
    def __init__(self, active_sequence=(0,), interrupt_after=None):
        self.active_sequence = list(active_sequence)
        self.interrupt_after = interrupt_after
        self.ticks = 0
        self.stop_calls = 0
        self.close_calls = []

    @property
    def active_workers(self):
        index = min(max(self.ticks - 1, 0), len(self.active_sequence) - 1)
        return self.active_sequence[index]

    def tick(self):
        self.ticks += 1
        if self.interrupt_after is not None and self.ticks >= self.interrupt_after:
            raise KeyboardInterrupt

    def stop_claiming(self):
        self.stop_calls += 1

    def close(self, grace_seconds=10):
        self.close_calls.append(grace_seconds)


class FakeRuntimeController:
    def __init__(self, auth_blocked=False):
        self.capacity = 0 if auth_blocked else 2
        self.auth_blocked = auth_blocked
        self.snapshots = []
        self.clears = 0
        self.failures = []

    def snapshot(self, active_workers):
        self.snapshots.append(active_workers)
        return {
            "mode": "auth_blocked" if self.auth_blocked else "dual",
            "maxWorkers": 2,
            "activeWorkers": active_workers,
            "degradedUntil": None,
            "degradeReason": None,
            "authBlocked": self.auth_blocked,
        }

    def clear_auth_block(self):
        self.clears += 1
        self.auth_blocked = False
        self.capacity = 2

    def record_failure(self, error, *, quality=True):
        self.failures.append((error, quality))


class RuntimeClient:
    def __init__(self, model_results=(["model-a"],)):
        self.model_results = iter(model_results)
        self.heartbeats = []

    def models(self):
        result = next(self.model_results)
        if isinstance(result, Exception):
            raise result
        return result

    def heartbeat(self, models, runtime=None):
        self.heartbeats.append((models, runtime))


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


class FakeRouteManager:
    current_node = "Hong Kong 04"
    blocked = False
    recovering = False

    def __init__(self):
        self.failures = []
        self.failure_objects = []

    def record_failure(self, error):
        self.failures.append(str(error))
        self.failure_objects.append(error)
        return True

    @contextmanager
    def claim_guard(self):
        yield not self.recovering and not self.blocked


class FakeTracker:
    def __init__(self):
        self.successes = []
        self.api_calls = []

    def record_api_call(self, event):
        self.api_calls.append(event)
        return {}

    def record_success(self, step_id, **values):
        self.successes.append((step_id, values))
        return {
            "sampleSize": 1,
            "targetMeasured": False,
            "targetMet": False,
        }


class EnvironmentTests(unittest.TestCase):
    def test_bridge_runtime_environment_defaults(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(3, bounded_int_env("CHANGYI_BRIDGE_MAX_WORKERS", 3, 1, 3))
            self.assertEqual(
                1800,
                bounded_int_env(
                    "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS", 1800, 60, 1800
                ),
            )
            self.assertTrue(
                strict_bool_env("CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY", True)
            )

    def test_bridge_runtime_environment_accepts_bounds_and_clear_booleans(self):
        for value, expected in (("1", 1), ("2", 2), ("3", 3)):
            with self.subTest(max_workers=value), patch.dict(
                os.environ, {"MAX": value}, clear=True
            ):
                self.assertEqual(expected, bounded_int_env("MAX", 3, 1, 3))
        for value, expected in (("60", 60), ("1800", 1800)):
            with self.subTest(timeout=value), patch.dict(
                os.environ, {"TIMEOUT": value}, clear=True
            ):
                self.assertEqual(
                    expected, bounded_int_env("TIMEOUT", 1800, 60, 1800)
                )
        for value, expected in (
            ("true", True),
            ("TRUE", True),
            ("1", True),
            ("yes", True),
            ("on", True),
            ("false", False),
            ("FALSE", False),
            ("0", False),
            ("no", False),
            ("off", False),
        ):
            with self.subTest(boolean=value), patch.dict(
                os.environ, {"BOOL": value}, clear=True
            ):
                self.assertIs(expected, strict_bool_env("BOOL", not expected))

    def test_bridge_runtime_environment_rejects_invalid_values(self):
        cases = (
            ("MAX", "0", lambda: bounded_int_env("MAX", 3, 1, 3)),
            ("MAX", "4", lambda: bounded_int_env("MAX", 3, 1, 3)),
            ("MAX", "1.5", lambda: bounded_int_env("MAX", 3, 1, 3)),
            ("TIMEOUT", "59", lambda: bounded_int_env("TIMEOUT", 1800, 60, 1800)),
            (
                "TIMEOUT",
                "1801",
                lambda: bounded_int_env("TIMEOUT", 1800, 60, 1800),
            ),
            ("BOOL", "sometimes", lambda: strict_bool_env("BOOL", True)),
            ("BOOL", "", lambda: strict_bool_env("BOOL", True)),
        )
        for name, value, parse in cases:
            with self.subTest(name=name, value=value), patch.dict(
                os.environ, {name: value}, clear=True
            ):
                with self.assertRaises(SystemExit):
                    parse()


class StatusError(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__(f"HTTP {status}")
class RunTests(unittest.TestCase):
    def _run_failing_scheduled_process(self, worker, process, route):
        class FailureScheduler(FakeScheduler):
            def __init__(self, scheduled_process):
                super().__init__()
                self.scheduled_process = scheduled_process
                self.caught = None

            def tick(self):
                self.ticks += 1
                if self.ticks == 1:
                    try:
                        self.scheduled_process(
                            worker,
                            {"id": "step-1"},
                            "gpt-image-2",
                        )
                    except RuntimeError as exc:
                        self.caught = exc
                        return
                raise KeyboardInterrupt

        schedulers = []

        def scheduler_factory(**kwargs):
            scheduler = FailureScheduler(kwargs["process"])
            scheduler.is_quality_failure = kwargs["is_quality_failure"]
            scheduler.is_quality_success = kwargs["is_quality_success"]
            schedulers.append(scheduler)
            return scheduler

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: worker,
            controller=FakeRuntimeController(),
            scheduler_factory=scheduler_factory,
            route_manager=route,
            throughput_tracker=FakeTracker(),
            process=process,
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=lambda seconds: None,
        )
        return schedulers[0]

    def test_invalid_claim_is_failed_without_throughput_success(self):
        tracker = FakeTracker()
        scheduler = FakeScheduler(interrupt_after=1)

        class InvalidClaimWorker:
            def __init__(self):
                self.failures = []

            def fail(self, *args, **kwargs):
                self.failures.append((args, kwargs))

        worker = InvalidClaimWorker()

        def scheduler_factory(**kwargs):
            kwargs["process"](
                worker,
                {
                    "id": "invalid-step",
                    "taskType": "image_generation",
                    "prompt": "",
                    "model": "gpt-image-2",
                    "ratio": "square",
                    "claimToken": "claim-token",
                },
                "gpt-image-2",
            )
            return scheduler

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: worker,
            controller=FakeRuntimeController(),
            scheduler_factory=scheduler_factory,
            throughput_tracker=tracker,
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=lambda seconds: None,
        )

        self.assertEqual(1, len(worker.failures))
        self.assertEqual([], tracker.successes)

    def test_runner_reports_image_success_to_throughput_tracker(self):
        route = FakeRouteManager()
        tracker = FakeTracker()
        scheduler = FakeScheduler(interrupt_after=1)
        times = iter((10.0, 42.0, 43.0))

        def scheduler_factory(**kwargs):
            kwargs["process"](
                object(),
                {"id": "step-1", "outputName": "one.png"},
                "gpt-image-2",
            )
            return scheduler

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: object(),
            controller=FakeRuntimeController(),
            scheduler_factory=scheduler_factory,
            route_manager=route,
            throughput_tracker=tracker,
            process=lambda worker, step, model: True,
            model="gpt-image-2",
            monotonic=lambda: next(times),
            sleep=lambda seconds: None,
        )

        self.assertEqual("step-1", tracker.successes[0][0])
        self.assertEqual("Hong Kong 04", tracker.successes[0][1]["node"])
        self.assertEqual(10.0, tracker.successes[0][1]["started_at"])
        self.assertEqual(42.0, tracker.successes[0][1]["completed_at"])

    def test_step_success_uses_worker_node_from_api_start(self):
        route = FakeRouteManager()
        tracker = FakeTracker()
        scheduler = FakeScheduler(interrupt_after=1)
        encoded = base64.b64encode(
            b"\x89PNG\r\n\x1a\ngenerated"
        ).decode()

        class SwitchingTransport:
            def request(self, method, url, headers=None, body=None):
                route.current_node = "United States 03"
                return (
                    200,
                    json.dumps(
                        {"data": [{"b64_json": encoded}]}
                    ).encode(),
                    {},
                )

        supplied_worker = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            SwitchingTransport(),
        )

        def scheduler_factory(**kwargs):
            worker = kwargs["worker_factory"]()
            kwargs["process"](
                worker,
                {"id": "step-node-attribution"},
                "gpt-image-2",
            )
            return scheduler

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: supplied_worker,
            controller=FakeRuntimeController(),
            scheduler_factory=scheduler_factory,
            route_manager=route,
            throughput_tracker=tracker,
            process=lambda worker, step, model: (
                worker.generate("prompt", model, "square") and True
            ),
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=lambda seconds: None,
        )

        self.assertEqual("United States 03", route.current_node)
        self.assertEqual(
            "Hong Kong 04",
            tracker.api_calls[0]["node"],
        )
        self.assertEqual(
            "Hong Kong 04",
            tracker.successes[0][1]["node"],
        )

    def test_runner_sends_only_generate_and_edit_transport_errors_to_route(self):
        operations = (
            (
                "generate",
                lambda worker: worker.generate(
                    "prompt", "gpt-image-2", "square"
                ),
            ),
            (
                "edit",
                lambda worker: worker.edit_images(
                    [b"\x89PNG\r\n\x1a\nreference"],
                    "prompt",
                    "gpt-image-2",
                ),
            ),
        )
        for name, operation in operations:
            with self.subTest(name=name):
                original = RuntimeError("unexpected EOF")
                worker = BridgeClient(
                    "https://worker.example",
                    "bridge-secret",
                    "api-secret",
                    RaisingTransport(original),
                )
                route = FakeRouteManager()
                scheduler = self._run_failing_scheduled_process(
                    worker,
                    lambda worker, step, model: operation(worker),
                    route,
                )

                self.assertIs(scheduler.caught, original)
                self.assertEqual([original], route.failure_objects)
                self.assertIs(worker._last_image_api_error, original)
                self.assertTrue(
                    scheduler.is_quality_failure(worker, original)
                )

    def test_non_image_failures_never_reach_route_manager(self):
        for operation in (
            "custom",
            "asset",
            "claim",
            "complete",
            "fail",
            "heartbeat",
        ):
            with self.subTest(operation=operation):
                original = RuntimeError("unexpected EOF")
                worker = BridgeClient(
                    "https://worker.example",
                    "bridge-secret",
                    "api-secret",
                    RaisingTransport(original),
                )
                route = FakeRouteManager()

                def process(worker, _step, _model):
                    if operation == "custom":
                        raise original
                    if operation == "asset":
                        return worker.download_asset("asset.png")
                    if operation == "claim":
                        return worker.claim()
                    if operation == "complete":
                        return worker.complete("step-1", b"png")
                    if operation == "fail":
                        return worker.fail("step-1", "failed")
                    return worker.heartbeat(["gpt-image-2"])

                scheduler = self._run_failing_scheduled_process(
                    worker,
                    process,
                    route,
                )

                self.assertIs(scheduler.caught, original)
                self.assertEqual([], route.failure_objects)
                self.assertIsNone(worker._last_image_api_error)
                self.assertFalse(
                    scheduler.is_quality_failure(worker, original)
                )

    def test_blocked_route_stops_new_claims_before_scheduler_tick(self):
        route = FakeRouteManager()
        route.blocked = True

        class BlockingScheduler(FakeScheduler):
            def __init__(self):
                super().__init__()
                self.stopped_before_tick = False

            def tick(self):
                self.stopped_before_tick = self.stop_calls > 0
                raise KeyboardInterrupt

        scheduler = BlockingScheduler()
        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: object(),
            controller=FakeRuntimeController(),
            scheduler_factory=lambda **kwargs: scheduler,
            route_manager=route,
            throughput_tracker=FakeTracker(),
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=lambda seconds: None,
        )

        self.assertTrue(scheduler.stopped_before_tick)

    def test_blocked_recovering_route_pauses_without_stopping_claims(self):
        route = FakeRouteManager()
        route.blocked = True
        route.recovering = True

        class RecoveryScheduler(FakeScheduler):
            def __init__(self):
                super().__init__()
                self.stop_calls_before_tick = None

            def tick(self):
                self.stop_calls_before_tick = self.stop_calls
                self.ticks += 1
                raise KeyboardInterrupt

        scheduler = RecoveryScheduler()
        paused_states = []

        def finish_recovery(_seconds):
            paused_states.append((scheduler.stop_calls, scheduler.ticks))
            route.blocked = False
            route.recovering = False

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: object(),
            controller=FakeRuntimeController(),
            scheduler_factory=lambda **kwargs: scheduler,
            route_manager=route,
            throughput_tracker=FakeTracker(),
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=finish_recovery,
        )

        self.assertEqual([(0, 0)], paused_states)
        self.assertEqual(0, scheduler.stop_calls_before_tick)
        self.assertEqual(1, scheduler.ticks)
        self.assertEqual(1, scheduler.stop_calls)

    def test_recovering_route_pauses_ticks_then_resumes_after_probe(self):
        probe_entered = threading.Event()
        release_probe = threading.Event()

        class RouteController:
            def snapshot(self):
                return RouteSnapshot(
                    "AI",
                    "Hong Kong 04",
                    ("Hong Kong 04", "United States 03"),
                )

            def delay(self, node):
                return 1

            def select(self, group, node):
                pass

        def probe(_node):
            probe_entered.set()
            if not release_probe.wait(timeout=2):
                raise AssertionError("test did not release probe")
            return True

        route = ImageRouteFailover(
            RouteController(),
            probe,
            now=lambda: 1000,
        )
        route.record_failure(RuntimeError("unexpected EOF"))
        recovery = threading.Thread(
            target=lambda: route.record_failure(
                RuntimeError("unexpected EOF")
            )
        )
        recovery.start()
        self.assertTrue(probe_entered.wait(timeout=2))

        scheduler = FakeScheduler(interrupt_after=1)
        pause_observed = []

        def release_after_paused_loop(_seconds):
            pause_observed.append(scheduler.ticks)
            release_probe.set()
            recovery.join(timeout=2)

        try:
            run(
                client=RuntimeClient(([],)),
                worker_factory=lambda: object(),
                controller=FakeRuntimeController(),
                scheduler_factory=lambda **kwargs: scheduler,
                route_manager=route,
                throughput_tracker=FakeTracker(),
                model="gpt-image-2",
                monotonic=lambda: 0.0,
                sleep=release_after_paused_loop,
            )
        finally:
            release_probe.set()
            recovery.join(timeout=2)

        self.assertFalse(recovery.is_alive())
        self.assertEqual([0], pause_observed)
        self.assertEqual(1, scheduler.ticks)

    def test_missing_mihomo_environment_is_safe_when_failover_is_disabled(self):
        scheduler = FakeScheduler(interrupt_after=1)
        with patch.dict(os.environ, {}, clear=True):
            run(
                client=RuntimeClient(([],)),
                worker_factory=lambda: object(),
                controller=FakeRuntimeController(),
                scheduler_factory=lambda **kwargs: scheduler,
                throughput_tracker=FakeTracker(),
                model="gpt-image-2",
                monotonic=lambda: 0.0,
                sleep=lambda seconds: None,
            )

        self.assertEqual(1, scheduler.ticks)

    def test_runner_composes_coordinator_and_fresh_workers_with_same_timeout(self):
        created = []
        scheduler_args = {}

        class Client:
            def __init__(self, *args, **kwargs):
                self.args = args
                self.kwargs = kwargs
                self.result_url_validator = kwargs.get("result_url_validator", object())
                self.trusted_result_hosts = kwargs.get(
                    "trusted_result_hosts", ("cdn.example",)
                )
                created.append(self)

            def models(self):
                return []

            def heartbeat(self, models, runtime=None):
                pass

        scheduler = FakeScheduler(interrupt_after=1)

        def scheduler_factory(**kwargs):
            scheduler_args.update(kwargs)
            return scheduler

        env = {
            "CHANGYI_WORKER_URL": "https://worker.example",
            "CHANGYI_BRIDGE_KEY": "bridge-key",
            "CLI_PROXY_API_KEY": "local-key",
            "CLI_PROXY_BASE_URL": "http://127.0.0.1:9999/v1",
            "CLI_PROXY_IMAGE_MODEL": "image-model",
            "CLI_PROXY_RESULT_HOSTS": "cdn.example",
            "CHANGYI_BRIDGE_MAX_WORKERS": "2",
            "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS": "777",
            "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY": "true",
        }
        with patch.dict(os.environ, env, clear=True), patch(
            "bridge.runner.BridgeClient", Client
        ):
            run(
                sleep=lambda seconds: None,
                scheduler_factory=scheduler_factory,
                monotonic=lambda: 0.0,
            )

        worker_one = scheduler_args["worker_factory"]()
        worker_two = scheduler_args["worker_factory"]()
        self.assertEqual(3, len(created))
        self.assertIs(created[0], scheduler_args["coordinator"])
        self.assertIsNot(worker_one, worker_two)
        self.assertNotIn("image_observer", created[0].kwargs)
        self.assertNotIn("image_node_provider", created[0].kwargs)
        self.assertTrue(callable(worker_one.kwargs["image_observer"]))
        self.assertTrue(callable(worker_one.kwargs["image_node_provider"]))
        self.assertTrue(callable(worker_two.kwargs["image_observer"]))
        self.assertTrue(callable(worker_two.kwargs["image_node_provider"]))
        self.assertIsNone(worker_one.kwargs["image_node_provider"]())
        for client in created:
            self.assertEqual(
                ("https://worker.example", "bridge-key", "local-key"), client.args
            )
            self.assertEqual("http://127.0.0.1:9999/v1", client.kwargs["local_api"])
            self.assertEqual(777, client.kwargs["local_api_timeout_seconds"])
            self.assertEqual(("cdn.example",), client.kwargs["trusted_result_hosts"])

    def test_explicit_bridge_worker_factory_gets_observer_and_node_provider(self):
        scheduler_args = {}
        scheduler = FakeScheduler(interrupt_after=1)
        route = FakeRouteManager()
        supplied_worker = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            T([]),
        )

        def scheduler_factory(**kwargs):
            scheduler_args.update(kwargs)
            return scheduler

        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: supplied_worker,
            controller=FakeRuntimeController(),
            scheduler_factory=scheduler_factory,
            route_manager=route,
            throughput_tracker=FakeTracker(),
            model="gpt-image-2",
            monotonic=lambda: 0.0,
            sleep=lambda seconds: None,
        )

        worker = scheduler_args["worker_factory"]()
        self.assertIs(supplied_worker, worker)
        self.assertTrue(callable(worker.image_observer))
        self.assertTrue(callable(worker.image_node_provider))
        self.assertEqual("Hong Kong 04", worker.image_node_provider())
        self.assertIs(scheduler_args["claim_gate"].__self__, route)

    def test_failover_probe_client_has_no_observer_or_node_provider(self):
        created = []
        captured = {}

        class Client:
            def __init__(self, *args, **kwargs):
                self.args = args
                self.kwargs = kwargs
                self.worker_url = args[0]
                self.bridge_key = args[1]
                self.api_key = args[2]
                self.local_api = kwargs.get("local_api", "http://local/v1")
                self.result_url_validator = kwargs.get(
                    "result_url_validator", lambda url: None
                )
                self.trusted_result_hosts = kwargs.get(
                    "trusted_result_hosts", ()
                )
                created.append(self)

            def models(self):
                return []

            def heartbeat(self, models, runtime=None):
                pass

            def generate(self, prompt, model, ratio):
                return b"probe-result"

        class RouteManager:
            blocked = False
            recovering = False
            current_node = "Hong Kong 04"

            def __init__(self, _controller, probe):
                captured["probe"] = probe

        coordinator = Client(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            local_api="http://local/v1",
        )
        env = {
            "CHANGYI_IMAGE_ROUTE_FAILOVER": "true",
            "MIHOMO_CONTROLLER_URL": "http://controller",
            "MIHOMO_CONTROLLER_SECRET": "controller-secret",
        }
        with patch.dict(os.environ, env, clear=True), patch(
            "bridge.runner.BridgeClient", Client
        ), patch("bridge.runner.MihomoController", return_value=object()), patch(
            "bridge.runner.ImageRouteFailover", RouteManager
        ):
            run(
                client=coordinator,
                worker_factory=lambda: object(),
                controller=FakeRuntimeController(),
                scheduler_factory=lambda **kwargs: FakeScheduler(
                    interrupt_after=1
                ),
                throughput_tracker=FakeTracker(),
                model="gpt-image-2",
                monotonic=lambda: 0.0,
                sleep=lambda seconds: None,
            )
            self.assertTrue(captured["probe"]("United States 03"))

        probe_client = created[-1]
        self.assertNotIn("image_observer", probe_client.kwargs)
        self.assertNotIn("image_node_provider", probe_client.kwargs)

    def test_heartbeat_every_ten_seconds_includes_runtime_snapshot(self):
        clock = FakeClock()
        scheduler = FakeScheduler(active_sequence=(0, 1), interrupt_after=12)
        controller = FakeRuntimeController()
        client = RuntimeClient((["model-a"], ["model-b"]))

        run(
            client=client,
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=clock.sleep,
            monotonic=clock.monotonic,
        )

        self.assertEqual(2, len(client.heartbeats))
        self.assertEqual(["model-a"], client.heartbeats[0][0])
        self.assertEqual(["model-b"], client.heartbeats[1][0])
        self.assertEqual([0, 0, 1], controller.snapshots)
        self.assertEqual(1, client.heartbeats[1][1]["activeWorkers"])

    def test_infrastructure_failures_are_not_quality_failures(self):
        class FailingHeartbeatClient(RuntimeClient):
            def heartbeat(self, models, runtime=None):
                raise RuntimeError("heartbeat offline")

        class FailingTickScheduler(FakeScheduler):
            def tick(self):
                self.ticks += 1
                if self.ticks == 1:
                    raise RuntimeError("coordinator offline")
                raise KeyboardInterrupt

        controller = FakeRuntimeController()
        run(
            client=FailingHeartbeatClient((RuntimeError("models offline"),)),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: FailingTickScheduler(),
            model="image-model",
            sleep=lambda seconds: None,
            monotonic=lambda: 0.0,
        )

        self.assertEqual(
            [
                ("models offline", False),
                ("heartbeat offline", False),
                ("coordinator offline", False),
            ],
            [(str(error), quality) for error, quality in controller.failures],
        )

    def test_non_auth_model_failure_does_not_authorize_clearing_auth_block(self):
        clock = FakeClock()
        scheduler = FakeScheduler(active_sequence=(0,), interrupt_after=5)
        controller = FakeRuntimeController(auth_blocked=True)
        client = RuntimeClient((RuntimeError("offline"), ["model-a"]))

        def advance(seconds):
            clock.sleep(3)
            if len(clock.sleeps) == 1:
                self.assertEqual(0, controller.clears)

        run(
            client=client,
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=advance,
            monotonic=clock.monotonic,
        )

        self.assertEqual(0, controller.clears)
        self.assertEqual(2, len(client.heartbeats))
        self.assertTrue(client.heartbeats[0][1]["authBlocked"])
        self.assertTrue(client.heartbeats[1][1]["authBlocked"])

    def test_runner_has_no_serial_global_circuit_state_or_fixed_backoffs(self):
        source = inspect.getsource(run)
        self.assertNotIn("consecutive", source)
        self.assertNotIn("300", source)
        self.assertNotIn("retry_delay", source)

    def test_loop_sleep_is_bounded_for_active_and_idle_scheduler(self):
        clock = FakeClock()
        scheduler = FakeScheduler(active_sequence=(1, 0), interrupt_after=3)
        client = RuntimeClient(([],))

        run(
            client=client,
            worker_factory=lambda: object(),
            controller=FakeRuntimeController(),
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=clock.sleep,
            monotonic=clock.monotonic,
        )

        self.assertEqual([1, 3], clock.sleeps)
        self.assertTrue(all(delay <= 3 for delay in clock.sleeps))

    def test_keyboard_interrupt_stops_claims_and_closes_with_ten_second_grace(self):
        scheduler = FakeScheduler(interrupt_after=1)
        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: object(),
            controller=FakeRuntimeController(),
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=lambda seconds: None,
            monotonic=lambda: 0.0,
        )

        self.assertEqual(1, scheduler.stop_calls)
        self.assertEqual([10], scheduler.close_calls)

    def test_runner_tick_rate_limit_does_not_degrade_quality_capacity(self):
        class RateLimitScheduler(FakeScheduler):
            def tick(self):
                self.ticks += 1
                if self.ticks == 1:
                    raise StatusError(429)
                raise KeyboardInterrupt

        controller = AdaptiveConcurrencyController(2)
        run(
            client=RuntimeClient(([],)),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: RateLimitScheduler(),
            model="image-model",
            sleep=lambda seconds: None,
            monotonic=lambda: 0.0,
        )

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_model_probe_auth_failure_blocks_claim_capacity(self):
        controller = AdaptiveConcurrencyController(2)
        scheduler = FakeScheduler(interrupt_after=2)
        run(
            client=RuntimeClient((StatusError(401),)),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=lambda seconds: None,
            monotonic=lambda: 0.0,
        )

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_successful_probe_clears_only_its_own_prior_auth_block(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(2)
        scheduler = FakeScheduler(interrupt_after=5)

        def sleep_and_check(seconds):
            clock.sleep(3)
            if len(clock.sleeps) == 1:
                self.assertEqual(0, controller.capacity)

        run(
            client=RuntimeClient((StatusError(401), ["model-a"])),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=sleep_and_check,
            monotonic=clock.monotonic,
        )

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_heartbeat_auth_block_is_not_cleared_by_model_discovery(self):
        class HeartbeatAuthClient(RuntimeClient):
            def __init__(self):
                super().__init__((["model-a"], ["model-b"]))
                self.attempts = 0

            def heartbeat(self, models, runtime=None):
                self.attempts += 1
                if self.attempts == 1:
                    raise StatusError(401)
                super().heartbeat(models, runtime)

        clock = FakeClock()
        controller = AdaptiveConcurrencyController(2)
        scheduler = FakeScheduler(interrupt_after=5)
        run(
            client=HeartbeatAuthClient(),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=lambda seconds: clock.sleep(3),
            monotonic=clock.monotonic,
        )

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_preblocked_controller_is_not_reowned_by_model_probe_auth(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(2)
        controller.record_failure(StatusError(401))
        scheduler = FakeScheduler(interrupt_after=5)

        run(
            client=RuntimeClient((StatusError(401), ["model-a"])),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: scheduler,
            model="image-model",
            sleep=lambda seconds: clock.sleep(3),
            monotonic=clock.monotonic,
        )

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_worker_auth_after_model_auth_prevents_model_probe_clear(self):
        class WorkerAuthScheduler(FakeScheduler):
            def __init__(self, on_failure):
                super().__init__(interrupt_after=5)
                self.on_failure = on_failure

            def tick(self):
                self.ticks += 1
                if self.ticks == 1:
                    self.on_failure(StatusError(401))
                if self.ticks >= self.interrupt_after:
                    raise KeyboardInterrupt

        clock = FakeClock()
        controller = AdaptiveConcurrencyController(2)

        run(
            client=RuntimeClient((StatusError(401), ["model-a"])),
            worker_factory=lambda: object(),
            controller=controller,
            scheduler_factory=lambda **kwargs: WorkerAuthScheduler(
                kwargs["on_failure"]
            ),
            model="image-model",
            sleep=lambda seconds: clock.sleep(3),
            monotonic=clock.monotonic,
        )

        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_network_timeout_is_classified_as_transient_upstream(self):
        status, error_kind = failure_details(TimeoutError("image request timed out"))
        self.assertIsNone(status)
        self.assertEqual(error_kind, "upstream")

if __name__=='__main__': unittest.main()






