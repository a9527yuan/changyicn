import threading
import unittest

from bridge.throughput import ThroughputTracker


class ThroughputTrackerTests(unittest.TestCase):
    def test_rolling_ten_successes_compute_completion_interval(self):
        tracker = ThroughputTracker(limit=10)

        for index in range(11):
            tracker.record_success(
                f"step-{index}",
                node="Hong Kong 04",
                started_at=index * 55 - 20,
                completed_at=index * 55,
            )

        snapshot = tracker.snapshot()
        self.assertEqual(snapshot["sampleSize"], 10)
        self.assertTrue(snapshot["targetMeasured"])
        self.assertEqual(snapshot["averageCompletionIntervalSeconds"], 55)
        self.assertTrue(snapshot["targetMet"])
        self.assertEqual(snapshot["node"], "Hong Kong 04")

    def test_delayed_old_completion_cannot_displace_newer_concurrent_results(self):
        tracker = ThroughputTracker(limit=3, target_seconds=60)
        newer_records_written = threading.Barrier(4)

        def record_newer(completed_at):
            tracker.record_success(
                f"step-{completed_at}",
                node=f"node-{completed_at}",
                started_at=completed_at - 10,
                completed_at=completed_at,
            )
            newer_records_written.wait()

        def record_delayed_old():
            newer_records_written.wait()
            tracker.record_success(
                "step-50",
                node="node-50",
                started_at=40,
                completed_at=50,
            )

        threads = [
            threading.Thread(target=record_newer, args=(completed_at,))
            for completed_at in (100, 200, 300)
        ]
        threads.append(threading.Thread(target=record_delayed_old))

        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=2)
            self.assertFalse(thread.is_alive())

        snapshot = tracker.snapshot()
        self.assertEqual(snapshot["sampleSize"], 3)
        self.assertEqual(snapshot["averageCompletionIntervalSeconds"], 100)
        self.assertFalse(snapshot["targetMet"])
        self.assertEqual(snapshot["node"], "node-300")

    def test_less_than_ten_successes_do_not_claim_target(self):
        tracker = ThroughputTracker(limit=10)

        tracker.record_success(
            "step-1",
            node="Hong Kong 04",
            started_at=0,
            completed_at=50,
        )

        snapshot = tracker.snapshot()
        self.assertEqual(snapshot["sampleSize"], 1)
        self.assertFalse(snapshot["targetMeasured"])
        self.assertIsNone(snapshot["averageCompletionIntervalSeconds"])
        self.assertFalse(snapshot["targetMet"])

    def test_api_call_event_keeps_only_allowlisted_timing_fields(self):
        tracker = ThroughputTracker(limit=10)
        event = {
            "endpoint": "images/edits",
            "startedAt": 42,
            "completedAt": 10,
            "succeeded": False,
            "node": "Hong Kong 04",
            "prompt": "private prompt",
            "apiKey": "private key",
            "images": [b"private image"],
            "headers": {"Authorization": "private header"},
            "URL": "https://private.example/result",
            "OAuth": "private token",
            "referenceNames": ["private-name.png"],
        }

        snapshot = tracker.record_api_call(event)

        self.assertEqual(snapshot["lastApiDurationSeconds"], 0)
        self.assertEqual(
            set(snapshot),
            {
                "sampleSize",
                "targetMeasured",
                "averageCompletionIntervalSeconds",
                "targetMet",
                "node",
                "lastApiDurationSeconds",
            },
        )
        serialized = repr(snapshot)
        for sensitive_value in (
            "private prompt",
            "private key",
            "private image",
            "private header",
            "private.example",
            "private token",
            "private-name.png",
        ):
            self.assertNotIn(sensitive_value, serialized)


if __name__ == "__main__":
    unittest.main()
