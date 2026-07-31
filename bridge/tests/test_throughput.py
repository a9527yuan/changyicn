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
        self.assertEqual(
            [success["stepId"] for success in tracker._successes],
            [f"step-{index}" for index in range(1, 11)],
        )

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
            dict(tracker._api_calls[-1]),
            {
                "endpoint": "images/edits",
                "startedAt": 42,
                "completedAt": 10,
                "succeeded": False,
                "node": "Hong Kong 04",
                "durationSeconds": 0,
            },
        )


if __name__ == "__main__":
    unittest.main()
