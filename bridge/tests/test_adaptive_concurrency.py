import unittest
import urllib.error

from bridge.concurrency import AdaptiveConcurrencyController, failure_details


class FakeClock:
    def __init__(self, epoch=1_700_000_000.0):
        self.epoch = epoch

    def __call__(self):
        return self.epoch

    def advance(self, seconds):
        self.epoch += seconds


class ErrorWithDetails(Exception):
    def __init__(self, message="", *, status=None, code=None, error_kind=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.error_kind = error_kind


class AdaptiveConcurrencyControllerTests(unittest.TestCase):
    def test_starts_at_dual_capacity(self):
        controller = AdaptiveConcurrencyController(max_workers=2)

        self.assertEqual(2, controller.capacity)
        self.assertEqual(
            {
                "mode": "dual",
                "maxWorkers": 2,
                "activeWorkers": 0,
                "degradedUntil": None,
                "degradeReason": None,
                "authBlocked": False,
            },
            controller.snapshot(active_workers=0),
        )

    def test_max_workers_accepts_only_one_two_or_three(self):
        for valid_value in (1, 2, 3):
            self.assertEqual(valid_value, AdaptiveConcurrencyController(valid_value).max_workers)
        for invalid_value in (0, 4, -1, None):
            with self.subTest(invalid_value=invalid_value):
                with self.assertRaises(ValueError):
                    AdaptiveConcurrencyController(max_workers=invalid_value)

    def test_max_workers_rejects_bool_and_float(self):
        for invalid_value in (True, False, 1.0, 2.0, 3.0):
            with self.subTest(invalid_value=invalid_value):
                with self.assertRaises(ValueError):
                    AdaptiveConcurrencyController(max_workers=invalid_value)

    def test_starts_at_triple_capacity(self):
        controller = AdaptiveConcurrencyController(max_workers=3)
        self.assertEqual(3, controller.capacity)
        self.assertEqual("triple", controller.snapshot(3)["mode"])

    def test_rate_limit_immediately_enters_single_protection(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)

        controller.record_failure(ErrorWithDetails(status=429))

        self.assertEqual(1, controller.capacity)
        self.assertEqual(
            {
                "mode": "single_protection",
                "maxWorkers": 2,
                "activeWorkers": 1,
                "degradedUntil": "2023-11-14T22:18:20Z",
                "degradeReason": "rate_limit",
                "authBlocked": False,
            },
            controller.snapshot(active_workers=1),
        )

    def test_two_transient_failures_inside_rolling_window_enter_protection(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)

        controller.record_failure(ErrorWithDetails(status=503))
        clock.advance(599)
        controller.record_failure(ConnectionError("connection reset"))

        self.assertEqual(1, controller.capacity)
        self.assertEqual("upstream", controller.snapshot(0)["degradeReason"])

    def test_triple_degrades_safely_and_recovers_one_level_per_five_successes(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=3, now=clock)
        controller.record_failure(ErrorWithDetails(status=429))
        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual_protection", controller.snapshot(2)["mode"])
        clock.advance(10)
        controller.record_failure(ErrorWithDetails(status=503))
        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(1)["mode"])
        clock.advance(300)
        for _ in range(4):
            controller.record_success()
        self.assertEqual(1, controller.capacity)
        controller.record_success()
        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual_protection", controller.snapshot(0)["mode"])
        clock.advance(300)
        for _ in range(5):
            controller.record_success()
        self.assertEqual(3, controller.capacity)
        self.assertEqual("triple", controller.snapshot(0)["mode"])

    def test_triple_transient_threshold_enters_dual_protection(self):
        controller = AdaptiveConcurrencyController(max_workers=3)
        controller.record_failure(ErrorWithDetails(status=503))
        controller.record_failure(ConnectionError("connection reset"))
        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual_protection", controller.snapshot(0)["mode"])

    def test_transient_failures_outside_rolling_window_do_not_combine(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)

        controller.record_failure(ErrorWithDetails(status=503))
        clock.advance(601)
        controller.record_failure(ErrorWithDetails(status=502))

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_transient_failures_at_exact_rolling_window_boundary_combine(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)

        controller.record_failure(ErrorWithDetails(status=503))
        clock.advance(600)
        controller.record_failure(ErrorWithDetails(status=502))

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(0)["mode"])

    def test_transient_failure_while_protected_resets_cooldown_and_recovery(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)
        controller.record_failure(ErrorWithDetails(status=429))
        clock.advance(300)
        controller.record_success()
        controller.record_success()

        clock.advance(10)
        controller.record_failure(ErrorWithDetails(status=503))

        self.assertEqual("2023-11-14T22:23:30Z", controller.snapshot(0)["degradedUntil"])
        clock.advance(300)
        controller.record_success()
        controller.record_success()
        self.assertEqual(1, controller.capacity)

    def test_recovery_counts_only_five_successes_after_cooldown(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)
        controller.record_failure(ErrorWithDetails(error_kind="rate_limit"))

        controller.record_success()
        controller.record_success()
        controller.record_success()
        clock.advance(299)
        controller.record_success()
        self.assertEqual(1, controller.capacity)

        clock.advance(1)
        for _ in range(4):
            controller.record_success()
        self.assertEqual(1, controller.capacity)
        controller.record_success()

        self.assertEqual(2, controller.capacity)
        snapshot = controller.snapshot(0)
        self.assertEqual("dual", snapshot["mode"])
        self.assertIsNone(snapshot["degradedUntil"])
        self.assertIsNone(snapshot["degradeReason"])

        controller.record_failure(ErrorWithDetails(status=503))
        self.assertEqual(2, controller.capacity)

    def test_authentication_failure_blocks_until_explicit_clear(self):
        controller = AdaptiveConcurrencyController(max_workers=2)

        controller.record_failure(ErrorWithDetails(status=401))

        self.assertEqual(0, controller.capacity)
        snapshot = controller.snapshot(0)
        self.assertEqual("auth_blocked", snapshot["mode"])
        self.assertTrue(snapshot["authBlocked"])
        controller.record_success()
        self.assertEqual(0, controller.capacity)

        controller.clear_auth_block()

        self.assertEqual(2, controller.capacity)
        self.assertFalse(controller.snapshot(0)["authBlocked"])

    def test_nonquality_transient_does_not_degrade_capacity(self):
        controller = AdaptiveConcurrencyController(max_workers=3)

        controller.record_failure(ErrorWithDetails(status=429), quality=False)
        controller.record_failure(ErrorWithDetails(status=503), quality=False)

        self.assertEqual(3, controller.capacity)
        self.assertEqual("triple", controller.snapshot(0)["mode"])

    def test_nonquality_authentication_still_blocks(self):
        controller = AdaptiveConcurrencyController(max_workers=3)

        controller.record_failure(ErrorWithDetails(status=401), quality=False)

        self.assertEqual(0, controller.capacity)
        self.assertTrue(controller.snapshot(0)["authBlocked"])

    def test_clearing_auth_block_retains_existing_degradation(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock)
        controller.record_failure(ErrorWithDetails(status=429))
        controller.record_failure(ErrorWithDetails(error_kind="auth"))

        controller.clear_auth_block()

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single_protection", controller.snapshot(0)["mode"])

    def test_max_workers_one_stays_single_except_when_auth_blocked(self):
        controller = AdaptiveConcurrencyController(max_workers=1)
        controller.record_failure(ErrorWithDetails(status=429))

        self.assertEqual(1, controller.capacity)
        self.assertEqual("single", controller.snapshot(1)["mode"])
        self.assertIsNone(controller.snapshot(1)["degradedUntil"])

        controller.record_failure(ErrorWithDetails(status=403))
        self.assertEqual(0, controller.capacity)
        self.assertEqual("auth_blocked", controller.snapshot(0)["mode"])

    def test_nonadaptive_two_workers_stays_fixed_dual(self):
        controller = AdaptiveConcurrencyController(max_workers=2, adaptive=False)
        controller.record_failure(ErrorWithDetails(status=429))

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(2)["mode"])

    def test_nonadaptive_three_workers_stays_fixed_triple(self):
        controller = AdaptiveConcurrencyController(max_workers=3, adaptive=False)
        controller.record_failure(ErrorWithDetails(status=429))
        self.assertEqual(3, controller.capacity)
        self.assertEqual("triple", controller.snapshot(3)["mode"])

    def test_non_retryable_server_errors_do_not_enter_protection(self):
        controller = AdaptiveConcurrencyController(max_workers=2)

        controller.record_failure(ErrorWithDetails(status=501))
        controller.record_failure(ErrorWithDetails(status=505))

        self.assertEqual(2, controller.capacity)
        self.assertEqual("dual", controller.snapshot(0)["mode"])

    def test_snapshot_rejects_active_workers_outside_zero_to_two(self):
        controller = AdaptiveConcurrencyController(max_workers=2)

        for invalid_value in (-1, 3):
            with self.subTest(invalid_value=invalid_value):
                with self.assertRaises(ValueError):
                    controller.snapshot(invalid_value)

    def test_snapshot_accepts_zero_through_configured_max_workers(self):
        controller = AdaptiveConcurrencyController(max_workers=3)
        for active_workers in range(4):
            self.assertEqual(
                active_workers, controller.snapshot(active_workers)["activeWorkers"]
            )
        with self.assertRaises(ValueError):
            controller.snapshot(4)

    def test_snapshot_rejects_bool_and_float_active_workers(self):
        controller = AdaptiveConcurrencyController(max_workers=2)

        for invalid_value in (True, False, 0.0, 1.0, 2.0):
            with self.subTest(invalid_value=invalid_value):
                with self.assertRaises(ValueError):
                    controller.snapshot(invalid_value)


class FailureDetailsTests(unittest.TestCase):
    def test_classifies_auth_status_and_kind(self):
        self.assertEqual(
            (401, "authentication"),
            failure_details(ErrorWithDetails(status="401")),
        )
        self.assertEqual(
            (None, "authentication"),
            failure_details(ErrorWithDetails(error_kind="auth")),
        )

    def test_classifies_string_rate_limit_status(self):
        self.assertEqual(
            (429, "rate_limit"),
            failure_details(ErrorWithDetails(code="429")),
        )

    def test_explicit_authentication_kind_overrides_upstream_status_kind(self):
        self.assertEqual(
            (500, "authentication"),
            failure_details(ErrorWithDetails(status=500, error_kind="authentication")),
        )

    def test_explicit_rate_limit_kind_overrides_upstream_status_kind(self):
        self.assertEqual(
            (503, "rate_limit"),
            failure_details(ErrorWithDetails(status=503, error_kind="rate_limit")),
        )

    def test_classifies_timeout_as_upstream(self):
        self.assertEqual((None, "upstream"), failure_details(TimeoutError("timed out")))

    def test_classifies_unexpected_eof_as_upstream(self):
        self.assertEqual(
            (None, "upstream"),
            failure_details(Exception("Unexpected EOF while reading response")),
        )

    def test_classifies_supported_http_status_in_text(self):
        self.assertEqual(
            (503, "upstream"),
            failure_details(Exception("request failed: HTTP 503 Service Unavailable")),
        )

    def test_ordinary_http_error_preserves_status_without_transient_kind(self):
        error = urllib.error.HTTPError(
            "https://example.test",
            400,
            "Bad Request",
            hdrs=None,
            fp=None,
        )

        self.assertEqual((400, None), failure_details(error))

    def test_supported_http_error_uses_its_status(self):
        error = urllib.error.HTTPError(
            "https://example.test",
            500,
            "Internal Server Error",
            hdrs=None,
            fp=None,
        )

        self.assertEqual((500, "upstream"), failure_details(error))

    def test_non_retryable_server_http_errors_preserve_status_without_kind(self):
        for status in (501, 505):
            with self.subTest(status=status):
                error = urllib.error.HTTPError(
                    "https://example.test",
                    status,
                    "Server Error",
                    hdrs=None,
                    fp=None,
                )

                self.assertEqual((status, None), failure_details(error))

    def test_ignores_unrelated_numbers_and_messages(self):
        self.assertEqual(
            (None, None),
            failure_details(Exception("processed 429 records without an error")),
        )


if __name__ == "__main__":
    unittest.main()
