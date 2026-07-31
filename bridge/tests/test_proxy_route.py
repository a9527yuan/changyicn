import json
import threading
import unittest
from urllib.parse import parse_qs, unquote, urlsplit

from bridge.proxy_route import (
    ImageRouteFailover,
    MihomoController,
    RouteSnapshot,
    is_route_failure,
)


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, method, url, headers, body, timeout):
        self.calls.append((method, url, headers, body, timeout))
        response = self.responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        return response


class MihomoControllerTests(unittest.TestCase):
    def test_discovers_only_ai_selector_and_filters_non_leaf_candidates(self):
        payload = {
            "proxies": {
                "  💬 Ai 平台\t": {
                    "type": "Selector",
                    "now": "新加坡 02",
                    "all": [
                        "新加坡 02",
                        "香港 04",
                        "嵌套选择",
                        "自动测速",
                        "故障转移",
                        "负载均衡",
                        "不存在",
                    ],
                },
                "新加坡 02": {"type": "Unknown"},
                "香港 04": {"type": "Shadowsocks"},
                "嵌套选择": {"type": "Selector"},
                "自动测速": {"type": "URLTest"},
                "故障转移": {"type": "Fallback"},
                "负载均衡": {"type": "LoadBalance"},
                "普通选择": {"type": "Selector", "all": []},
            }
        }
        transport = FakeTransport([(200, json.dumps(payload).encode("utf-8"))])
        controller = MihomoController(
            "http://127.0.0.1:9097/",
            "controller-secret",
            transport=transport,
        )

        snapshot = controller.snapshot()

        self.assertEqual(
            RouteSnapshot(
                group="  💬 Ai 平台\t",
                current="新加坡 02",
                candidates=("新加坡 02", "香港 04"),
            ),
            snapshot,
        )
        method, url, headers, body, timeout = transport.calls[0]
        self.assertEqual("GET", method)
        self.assertEqual("http://127.0.0.1:9097/proxies", url)
        self.assertEqual("Bearer controller-secret", headers["Authorization"])
        self.assertIsNone(body)
        self.assertEqual(10, timeout)
        self.assertNotIn("controller-secret", repr(snapshot))
        self.assertNotIn("controller-secret", repr(controller))

    def test_rejects_missing_or_ambiguous_ai_selector(self):
        payloads = (
            {"proxies": {"普通选择": {"type": "Selector", "all": []}}},
            {
                "proxies": {
                    "AI": {"type": "Selector", "all": []},
                    "备用 ai": {"type": "Selector", "all": []},
                }
            },
        )

        for payload in payloads:
            with self.subTest(payload=payload):
                controller = MihomoController(
                    "http://127.0.0.1:9097",
                    "secret",
                    transport=FakeTransport(
                        [(200, json.dumps(payload).encode("utf-8"))]
                    ),
                )
                with self.assertRaisesRegex(RuntimeError, "not uniquely"):
                    controller.snapshot()

    def test_matches_standalone_ascii_ai_without_matching_word_substrings(self):
        for expected_group in ("💬 Ai平台", "AI Platform", "ai-平台"):
            with self.subTest(expected_group=expected_group):
                payload = {
                    "proxies": {
                        "Main Proxy": {
                            "type": "Selector",
                            "now": "node",
                            "all": ["node"],
                        },
                        "AIMain": {
                            "type": "Selector",
                            "now": "node",
                            "all": ["node"],
                        },
                        expected_group: {
                            "type": "Selector",
                            "now": "node",
                            "all": ["node"],
                        },
                        "node": {"type": "Unknown"},
                    }
                }
                controller = MihomoController(
                    "http://127.0.0.1:9097",
                    "secret",
                    transport=FakeTransport(
                        [(200, json.dumps(payload).encode("utf-8"))]
                    ),
                )

                snapshot = controller.snapshot()

                self.assertEqual(expected_group, snapshot.group)

    def test_delay_and_select_encode_unicode_paths_query_and_body(self):
        transport = FakeTransport([(200, b'{"delay":18}'), (204, b"")])
        controller = MihomoController(
            "http://127.0.0.1:9097",
            "secret",
            timeout=7,
            transport=transport,
        )

        self.assertEqual(18, controller.delay("香港 04/专线"))
        controller.select("💬 Ai平台/主", "香港 04/专线")

        delay_call = transport.calls[0]
        delay_url = urlsplit(delay_call[1])
        self.assertEqual(
            "/proxies/香港 04/专线/delay",
            unquote(delay_url.path),
        )
        self.assertNotIn("香港", delay_url.path)
        self.assertEqual(
            {
                "timeout": ["10000"],
                "url": [
                    "https://chatgpt.com/backend-api/codex/images/generations"
                ],
            },
            parse_qs(delay_url.query),
        )
        self.assertEqual(7, delay_call[4])

        select_call = transport.calls[1]
        self.assertEqual("PUT", select_call[0])
        self.assertEqual(
            "/proxies/💬 Ai平台/主",
            unquote(urlsplit(select_call[1]).path),
        )
        self.assertNotIn("💬", urlsplit(select_call[1]).path)
        self.assertEqual("application/json", select_call[2]["Content-Type"])
        self.assertEqual(
            {"name": "香港 04/专线"},
            json.loads(select_call[3].decode("utf-8")),
        )
        self.assertIn("香港".encode("utf-8"), select_call[3])
        self.assertNotIn(b"\\u", select_call[3])

    def test_sanitizes_transport_exceptions_that_echo_secret_headers(self):
        secret = "must-never-escape"
        transport = FakeTransport(
            [RuntimeError(f"headers included Bearer {secret}")]
        )
        controller = MihomoController(
            "http://127.0.0.1:9097",
            secret,
            transport=transport,
        )

        with self.assertRaises(RuntimeError) as raised:
            controller.snapshot()

        self.assertNotIn(secret, str(raised.exception))
        self.assertNotIn(secret, repr(raised.exception))

    def test_sanitizes_invalid_transport_status_that_echoes_secret(self):
        secret = "must-never-escape"
        controller = MihomoController(
            "http://127.0.0.1:9097",
            secret,
            transport=FakeTransport([(secret, b"")]),
        )

        with self.assertRaises(RuntimeError) as raised:
            controller.snapshot()

        self.assertNotIn(secret, str(raised.exception))
        self.assertNotIn(secret, repr(raised.exception))


class ErrorWithDetails(RuntimeError):
    def __init__(self, message="", *, status=None, error_kind=None):
        super().__init__(message)
        self.status = status
        self.error_kind = error_kind


class RouteFailureClassificationTests(unittest.TestCase):
    def test_route_gateway_statuses_always_trigger(self):
        for status in (502, 503, 504):
            with self.subTest(status=status):
                self.assertTrue(
                    is_route_failure(
                        ErrorWithDetails(
                            "no route marker",
                            status=status,
                            error_kind="authentication",
                        )
                    )
                )

    def test_client_auth_and_rate_limit_statuses_never_trigger(self):
        for status in (400, 401, 403, 429):
            with self.subTest(status=status):
                self.assertFalse(
                    is_route_failure(
                        ErrorWithDetails(
                            "unexpected EOF",
                            status=status,
                            error_kind="upstream",
                        )
                    )
                )

    def test_other_failures_require_upstream_kind_and_route_message(self):
        self.assertTrue(is_route_failure(RuntimeError("Unexpected EOF")))
        self.assertTrue(is_route_failure(TimeoutError("request timed out")))
        self.assertTrue(
            is_route_failure(ConnectionResetError("connection reset by peer"))
        )
        self.assertTrue(
            is_route_failure(
                ErrorWithDetails(
                    "remote end closed connection",
                    error_kind="upstream",
                )
            )
        )
        self.assertFalse(
            is_route_failure(
                ErrorWithDetails("unrelated failure", error_kind="upstream")
            )
        )
        self.assertFalse(
            is_route_failure(
                ErrorWithDetails(
                    "connection reset by peer",
                    error_kind="authentication",
                )
            )
        )
        self.assertFalse(
            is_route_failure(ErrorWithDetails("server error", status=500))
        )


class FakeController:
    def __init__(
        self,
        *,
        candidates=("新加坡 02", "香港 04", "美国 03"),
        delays=None,
    ):
        self.snapshot_value = RouteSnapshot(
            "💬 Ai平台",
            "新加坡 02",
            candidates,
        )
        self.delays = delays or {"香港 04": 17, "美国 03": 140}
        self.delay_calls = []
        self.selected = []
        self.snapshot_calls = 0

    def snapshot(self):
        self.snapshot_calls += 1
        return self.snapshot_value

    def delay(self, node):
        self.delay_calls.append(node)
        value = self.delays[node]
        if isinstance(value, BaseException):
            raise value
        return value

    def select(self, group, node):
        self.selected.append((group, node))


class TransactionController(FakeController):
    def __init__(self):
        super().__init__(
            candidates=("Original", "Candidate"),
            delays={"Candidate": 10},
        )
        self.snapshot_value = RouteSnapshot(
            "AI Platform",
            "Original",
            ("Original", "Candidate"),
        )
        self.active_node = "Original"
        self.fail_snapshot = False
        self.fail_candidate_select = False
        self.fail_restore = False

    def snapshot(self):
        self.snapshot_calls += 1
        if self.fail_snapshot:
            raise RuntimeError("controller-secret snapshot failure")
        return self.snapshot_value

    def select(self, group, node):
        self.selected.append((group, node))
        self.active_node = node
        if node == "Candidate" and self.fail_candidate_select:
            raise RuntimeError("controller-secret candidate select failure")
        if node == "Original" and self.fail_restore:
            raise RuntimeError("controller-secret restore failure")


class ImageRouteFailoverTests(unittest.TestCase):
    def test_initial_snapshot_sets_current_node_and_fails_fast(self):
        controller = FakeController()

        manager = ImageRouteFailover(
            controller,
            lambda node: True,
            now=lambda: 1000,
        )

        self.assertEqual(controller.snapshot_value.current, manager.current_node)
        self.assertEqual(1, controller.snapshot_calls)

        class BrokenController:
            def snapshot(self):
                raise RuntimeError(
                    "Mihomo controller request failed (ConnectionError)"
                )

        with self.assertRaisesRegex(
            RuntimeError,
            r"^Mihomo controller request failed \(ConnectionError\)$",
        ):
            ImageRouteFailover(BrokenController(), lambda node: True)

    def test_recovering_is_nonblocking_during_probe_and_cleared_afterward(self):
        probe_entered = threading.Event()
        release_probe = threading.Event()
        controller = FakeController(
            candidates=("鏂板姞鍧?02", "棣欐腐 04"),
            delays={"棣欐腐 04": 17},
        )

        def probe(_node):
            probe_entered.set()
            if not release_probe.wait(timeout=2):
                raise AssertionError("test did not release probe")
            return True

        manager = ImageRouteFailover(
            controller,
            probe,
            now=lambda: 1000,
        )
        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        recovery = threading.Thread(
            target=lambda: manager.record_failure(
                RuntimeError("unexpected EOF")
            )
        )
        recovery.start()
        try:
            self.assertTrue(probe_entered.wait(timeout=2))
            observed = []
            read_completed = threading.Event()

            def read_recovering():
                observed.append(manager.recovering)
                read_completed.set()

            reader = threading.Thread(target=read_recovering)
            reader.start()
            self.assertTrue(
                read_completed.wait(timeout=0.2),
                "recovering read waited for the recovery lock",
            )
            reader.join(timeout=2)
            self.assertEqual([True], observed)
        finally:
            release_probe.set()
            recovery.join(timeout=2)

        self.assertFalse(recovery.is_alive())
        self.assertFalse(manager.recovering)

    def test_recovery_snapshot_failure_blocks_without_escaping(self):
        controller = TransactionController()
        manager = ImageRouteFailover(
            controller,
            lambda node: True,
            now=lambda: 1000,
        )
        controller.fail_snapshot = True

        manager.record_failure(RuntimeError("unexpected EOF"))
        result = manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertFalse(result)
        self.assertTrue(manager.blocked)
        self.assertIsNone(manager.current_node)
        self.assertFalse(manager.recovering)
        self.assertEqual([], controller.selected)

    def test_failed_select_is_rolled_back_and_blocks_even_after_route_changed(self):
        controller = TransactionController()
        probe_calls = []
        manager = ImageRouteFailover(
            controller,
            lambda node: probe_calls.append(node) or True,
            now=lambda: 1000,
        )
        controller.fail_candidate_select = True

        manager.record_failure(RuntimeError("unexpected EOF"))
        result = manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertFalse(result)
        self.assertTrue(manager.blocked)
        self.assertEqual("Original", controller.active_node)
        self.assertEqual("Original", manager.current_node)
        self.assertEqual(
            [
                ("AI Platform", "Candidate"),
                ("AI Platform", "Original"),
            ],
            controller.selected,
        )
        self.assertEqual([], probe_calls)

    def test_restore_failure_blocks_and_marks_current_route_unknown(self):
        controller = TransactionController()
        manager = ImageRouteFailover(
            controller,
            lambda node: False,
            now=lambda: 1000,
        )
        controller.fail_restore = True

        manager.record_failure(RuntimeError("unexpected EOF"))
        result = manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertFalse(result)
        self.assertTrue(manager.blocked)
        self.assertIsNone(manager.current_node)
        self.assertFalse(manager.recovering)
        self.assertEqual(
            [
                ("AI Platform", "Candidate"),
                ("AI Platform", "Original"),
            ],
            controller.selected,
        )

    def test_two_eof_failures_try_low_delay_first_then_keep_probe_success(self):
        controller = FakeController()
        probes = {"香港 04": False, "美国 03": True}
        probe_calls = []

        def probe(node):
            probe_calls.append(node)
            return probes[node]

        manager = ImageRouteFailover(
            controller,
            probe,
            now=lambda: 1000,
        )

        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        self.assertEqual(1, controller.snapshot_calls)
        self.assertTrue(manager.record_failure(RuntimeError("unexpected EOF")))

        self.assertEqual(["香港 04", "美国 03"], probe_calls)
        self.assertEqual(
            [
                ("💬 Ai平台", "香港 04"),
                ("💬 Ai平台", "美国 03"),
            ],
            controller.selected,
        )
        self.assertEqual("美国 03", manager.current_node)
        self.assertFalse(manager.blocked)

    def test_failures_outside_window_do_not_combine(self):
        now = [1000]
        controller = FakeController()
        manager = ImageRouteFailover(
            controller,
            lambda node: True,
            now=lambda: now[0],
        )

        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        now[0] += 301
        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))

        self.assertEqual([], controller.selected)

    def test_client_auth_rate_limit_and_bad_input_never_switch(self):
        controller = FakeController()
        manager = ImageRouteFailover(
            controller,
            lambda node: True,
            now=lambda: 1,
        )

        for status in (400, 401, 403, 429):
            error = ErrorWithDetails("unexpected EOF", status=status)
            manager.record_failure(error)
            manager.record_failure(error)

        self.assertEqual([], controller.selected)
        self.assertEqual(1, controller.snapshot_calls)

    def test_all_failed_candidates_restore_original_and_cool_down(self):
        controller = FakeController()
        now = [1000]
        manager = ImageRouteFailover(
            controller,
            lambda node: False,
            now=lambda: now[0],
        )

        manager.record_failure(RuntimeError("unexpected EOF"))
        self.assertFalse(
            manager.record_failure(RuntimeError("unexpected EOF"))
        )

        self.assertEqual(
            [
                ("💬 Ai平台", "香港 04"),
                ("💬 Ai平台", "美国 03"),
                ("💬 Ai平台", "新加坡 02"),
            ],
            controller.selected,
        )
        self.assertEqual("新加坡 02", manager.current_node)
        self.assertTrue(manager.blocked)

        controller.selected.clear()
        controller.delay_calls.clear()
        now[0] += 60
        manager.record_failure(RuntimeError("unexpected EOF"))
        manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertEqual([], controller.delay_calls)
        self.assertEqual([], controller.selected)
        self.assertTrue(manager.blocked)

    def test_delay_failure_is_cooled_immediately(self):
        now = [1000]
        controller = FakeController(
            delays={
                "香港 04": TimeoutError("delay timed out"),
                "美国 03": 140,
            }
        )
        manager = ImageRouteFailover(
            controller,
            lambda node: False,
            now=lambda: now[0],
        )

        manager.record_failure(RuntimeError("unexpected EOF"))
        manager.record_failure(RuntimeError("unexpected EOF"))
        self.assertEqual(["香港 04", "美国 03"], controller.delay_calls)

        controller.delay_calls.clear()
        controller.selected.clear()
        now[0] += 60
        manager.record_failure(RuntimeError("unexpected EOF"))
        manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertEqual([], controller.delay_calls)
        self.assertEqual([], controller.selected)

    def test_no_available_candidate_sets_blocked_without_selecting(self):
        controller = FakeController(candidates=("新加坡 02",), delays={})
        manager = ImageRouteFailover(
            controller,
            lambda node: True,
            now=lambda: 1000,
        )

        manager.record_failure(RuntimeError("unexpected EOF"))
        result = manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertFalse(result)
        self.assertTrue(manager.blocked)
        self.assertEqual("新加坡 02", manager.current_node)
        self.assertEqual([], controller.selected)

    def test_probes_at_most_configured_candidates_in_delay_order(self):
        candidates = (
            "新加坡 02",
            "节点 1",
            "节点 2",
            "节点 3",
            "节点 4",
        )
        controller = FakeController(
            candidates=candidates,
            delays={"节点 1": 40, "节点 2": 10, "节点 3": 30, "节点 4": 20},
        )
        probe_calls = []
        manager = ImageRouteFailover(
            controller,
            lambda node: probe_calls.append(node) or False,
            now=lambda: 1000,
            max_candidates=3,
        )

        manager.record_failure(RuntimeError("unexpected EOF"))
        manager.record_failure(RuntimeError("unexpected EOF"))

        self.assertEqual(["节点 2", "节点 4", "节点 3"], probe_calls)
        self.assertNotIn(("💬 Ai平台", "节点 1"), controller.selected)
        self.assertEqual(("💬 Ai平台", "新加坡 02"), controller.selected[-1])

    def test_concurrent_failures_do_not_launch_duplicate_recovery(self):
        entered_delay = threading.Event()
        release_delay = threading.Event()
        second_started = threading.Event()

        class BlockingController(FakeController):
            def delay(self, node):
                self.delay_calls.append(node)
                entered_delay.set()
                if not release_delay.wait(timeout=2):
                    raise AssertionError("test did not release recovery")
                return self.delays[node]

        controller = BlockingController(
            candidates=("新加坡 02", "香港 04"),
            delays={"香港 04": 17},
        )
        probe_calls = []
        manager = ImageRouteFailover(
            controller,
            lambda node: probe_calls.append(node) or True,
            now=lambda: 1000,
        )
        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        results = []

        first = threading.Thread(
            target=lambda: results.append(
                manager.record_failure(RuntimeError("unexpected EOF"))
            )
        )

        def record_concurrently():
            second_started.set()
            results.append(
                manager.record_failure(RuntimeError("unexpected EOF"))
            )

        second = threading.Thread(target=record_concurrently)
        first.start()
        self.assertTrue(entered_delay.wait(timeout=2))
        second.start()
        self.assertTrue(second_started.wait(timeout=2))
        release_delay.set()
        first.join(timeout=2)
        second.join(timeout=2)

        self.assertFalse(first.is_alive())
        self.assertFalse(second.is_alive())
        self.assertEqual(2, controller.snapshot_calls)
        self.assertEqual([("💬 Ai平台", "香港 04")], controller.selected)
        self.assertEqual(["香港 04"], probe_calls)
        self.assertCountEqual([True, False], results)


if __name__ == "__main__":
    unittest.main()
