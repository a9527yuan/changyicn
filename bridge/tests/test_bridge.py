import base64
from dataclasses import fields
import json
import unittest
from unittest.mock import patch

PNG = b"\x89PNG\r\n\x1a\n"

from bridge.client import BridgeClient, ImageResultError, UrlTransport, retry_delay


class FakeUrlResponse:
    def __init__(self, body=b'{}', status=200, headers=None):
        self.body = body
        self.status = status
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, _limit):
        return self.body


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, method, url, headers=None, body=None):
        self.calls.append((method, url, headers or {}, body))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


class BridgeClientTests(unittest.TestCase):
    def test_generate_local_validation_failure_is_not_observed_or_transported(self):
        transport = FakeTransport([])
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            transport,
            image_observer=events.append,
        )

        with self.assertRaises(ValueError):
            client.generate("prompt", "gpt-image-2", "invalid-ratio")

        self.assertEqual(events, [])
        self.assertEqual(transport.calls, [])
        self.assertIsNone(client._last_image_api_error)

    def test_edit_local_validation_failures_are_not_observed_or_transported(self):
        cases = (
            ("empty images", [], "source", ImageResultError),
            ("too many images", [PNG] * 11, "source", ImageResultError),
            ("invalid ratio", [PNG], "invalid-ratio", ValueError),
        )

        for name, images, ratio, error in cases:
            with self.subTest(name=name):
                transport = FakeTransport([])
                events = []
                client = BridgeClient(
                    "https://worker.example",
                    "bridge-secret",
                    "api-secret",
                    transport,
                    image_observer=events.append,
                )

                with self.assertRaises(error):
                    client.edit_images(images, "prompt", "gpt-image-2", ratio)

                self.assertEqual(events, [])
                self.assertEqual(transport.calls, [])
                self.assertIsNone(client._last_image_api_error)

    @patch("bridge.client._multipart", side_effect=ValueError("cannot encode"))
    def test_edit_multipart_failure_is_not_observed_or_transported(self, _multipart):
        transport = FakeTransport([])
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            transport,
            image_observer=events.append,
        )

        with self.assertRaisesRegex(ValueError, "cannot encode"):
            client.edit_images([PNG], "prompt", "gpt-image-2")

        self.assertEqual(events, [])
        self.assertEqual(transport.calls, [])
        self.assertIsNone(client._last_image_api_error)

    @patch("bridge.client.time.monotonic", side_effect=[10.0, 12.5])
    def test_generate_observer_receives_allowlisted_success_event(self, _clock):
        payload = base64.b64encode(PNG + b"generated").decode()
        transport = FakeTransport(
            [(200, json.dumps({"data": [{"b64_json": payload}]}).encode(), {})]
        )
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            transport,
            image_observer=events.append,
        )

        result = client.generate("private prompt", "gpt-image-2", "square")

        self.assertEqual(result, PNG + b"generated")
        self.assertEqual(
            events,
            [
                {
                    "endpoint": "images/generations",
                    "startedAt": 10.0,
                    "completedAt": 12.5,
                    "succeeded": True,
                }
            ],
        )

    @patch("bridge.client.time.monotonic", side_effect=[20.0, 21.0])
    def test_generate_observer_runs_when_the_api_call_fails(self, _clock):
        original = RuntimeError("generation transport failed")
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport([original]),
            image_observer=events.append,
        )

        with self.assertRaises(RuntimeError) as caught:
            client.generate("private prompt", "gpt-image-2", "square")

        self.assertIs(caught.exception, original)
        self.assertIs(client._last_image_api_error, original)
        self.assertEqual(
            events,
            [
                {
                    "endpoint": "images/generations",
                    "startedAt": 20.0,
                    "completedAt": 21.0,
                    "succeeded": False,
                }
            ],
        )

    @patch("bridge.client.time.monotonic", side_effect=[30.0, 34.0])
    def test_edit_observer_receives_allowlisted_success_event(self, _clock):
        payload = base64.b64encode(PNG + b"edited").decode()
        transport = FakeTransport(
            [(200, json.dumps({"data": [{"b64_json": payload}]}).encode(), {})]
        )
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            transport,
            image_observer=events.append,
        )

        result = client.edit_images(
            [PNG + b"private reference"],
            "private prompt",
            "gpt-image-2",
        )

        self.assertEqual(result, PNG + b"edited")
        self.assertEqual(
            events,
            [
                {
                    "endpoint": "images/edits",
                    "startedAt": 30.0,
                    "completedAt": 34.0,
                    "succeeded": True,
                }
            ],
        )

    @patch("bridge.client.time.monotonic", side_effect=[40.0, 41.5])
    def test_edit_observer_runs_when_the_api_call_fails(self, _clock):
        original = RuntimeError("edit transport failed")
        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport([original]),
            image_observer=events.append,
        )

        with self.assertRaises(RuntimeError) as caught:
            client.edit_images([PNG + b"reference"], "prompt", "gpt-image-2")

        self.assertIs(caught.exception, original)
        self.assertIs(client._last_image_api_error, original)
        self.assertEqual(
            events,
            [
                {
                    "endpoint": "images/edits",
                    "startedAt": 40.0,
                    "completedAt": 41.5,
                    "succeeded": False,
                }
            ],
        )

    def test_successful_image_call_clears_prior_image_api_error(self):
        original = RuntimeError("unexpected EOF")
        payload = base64.b64encode(PNG + b"generated").decode()
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport(
                [
                    original,
                    (
                        200,
                        json.dumps(
                            {"data": [{"b64_json": payload}]}
                        ).encode(),
                        {},
                    ),
                ]
            ),
        )
        with self.assertRaises(RuntimeError):
            client.generate("prompt", "gpt-image-2", "square")
        self.assertIs(client._last_image_api_error, original)

        client.generate("prompt", "gpt-image-2", "square")

        self.assertIsNone(client._last_image_api_error)

    def test_image_result_validation_failure_keeps_original_action_error(self):
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport([(200, b"not-json", {})]),
        )

        with self.assertRaises(ImageResultError) as caught:
            client.generate("prompt", "gpt-image-2", "square")

        self.assertIs(client._last_image_api_error, caught.exception)

    def test_observer_failure_does_not_replace_successful_result(self):
        payload = base64.b64encode(PNG + b"generated").decode()

        def broken_observer(_event):
            raise RuntimeError("observer failed")

        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport(
                [
                    (
                        200,
                        json.dumps({"data": [{"b64_json": payload}]}).encode(),
                        {},
                    )
                ]
            ),
            image_observer=broken_observer,
        )

        self.assertEqual(
            client.generate("prompt", "gpt-image-2", "square"),
            PNG + b"generated",
        )

    def test_observer_failure_does_not_replace_action_failure(self):
        original = RuntimeError("generation transport failed")

        def broken_observer(_event):
            raise RuntimeError("observer failed")

        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport([original]),
            image_observer=broken_observer,
        )

        with self.assertRaises(RuntimeError) as caught:
            client.generate("prompt", "gpt-image-2", "square")

        self.assertIs(caught.exception, original)

    def test_image_event_uses_node_from_before_api_action(self):
        payload = base64.b64encode(PNG + b"generated").decode()
        node = ["Hong Kong 04"]

        class SwitchingTransport(FakeTransport):
            def request(self, method, url, headers=None, body=None):
                node[0] = "United States 03"
                return super().request(method, url, headers, body)

        events = []
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            SwitchingTransport(
                [
                    (
                        200,
                        json.dumps(
                            {"data": [{"b64_json": payload}]}
                        ).encode(),
                        {},
                    )
                ]
            ),
            image_observer=events.append,
            image_node_provider=lambda: node[0],
        )

        client.generate("prompt", "gpt-image-2", "square")

        self.assertEqual("Hong Kong 04", events[0]["node"])
        self.assertEqual("United States 03", node[0])

    def test_image_node_provider_failure_does_not_affect_api_action(self):
        payload = base64.b64encode(PNG + b"generated").decode()
        events = []

        def broken_provider():
            raise RuntimeError("provider failed")

        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport(
                [
                    (
                        200,
                        json.dumps(
                            {"data": [{"b64_json": payload}]}
                        ).encode(),
                        {},
                    )
                ]
            ),
            image_observer=events.append,
            image_node_provider=broken_provider,
        )

        result = client.generate("prompt", "gpt-image-2", "square")

        self.assertEqual(PNG + b"generated", result)
        self.assertIsNone(events[0]["node"])

    def test_repr_does_not_include_image_observer_or_node_provider(self):
        def uniquely_named_private_observer(_event):
            pass

        def uniquely_named_private_provider():
            return "private-node"

        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            FakeTransport([]),
            image_observer=uniquely_named_private_observer,
            image_node_provider=uniquely_named_private_provider,
        )

        self.assertNotIn("image_observer", repr(client))
        self.assertNotIn("uniquely_named_private_observer", repr(client))
        self.assertNotIn("image_node_provider", repr(client))
        self.assertNotIn("uniquely_named_private_provider", repr(client))
        error_field = next(
            item
            for item in fields(BridgeClient)
            if item.name == "_last_image_api_error"
        )
        self.assertFalse(error_field.init)
        self.assertFalse(error_field.repr)
        self.assertNotIn("_last_image_api_error", repr(client))

    @patch('bridge.client.urllib.request.urlopen', return_value=FakeUrlResponse())
    def test_url_transport_identifies_bridge_to_cloudflare(self, open_url):
        UrlTransport().request('POST', 'https://app.example.com/api/bridge/heartbeat', {}, b'{}')
        request = open_url.call_args.args[0]
        self.assertEqual(request.get_header('User-agent'), 'Changyi-Local-Image-Bridge/1.0')

    def test_heartbeat_reports_runtime_without_serializing_credentials(self):
        transport = FakeTransport([(200, b'{}', {})])
        client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", transport)
        runtime = {"mode": "dual", "maxWorkers": 2, "activeWorkers": 1, "degradedUntil": None, "degradeReason": None, "authBlocked": False}

        client.heartbeat(["gpt-image-2"], claim_token="claim-1", runtime=runtime)

        serialized = transport.calls[0][3]
        payload = json.loads(serialized)
        self.assertEqual(payload["models"], ["gpt-image-2"])
        self.assertIsInstance(payload["timestamp"], int)
        self.assertEqual(payload["claimToken"], "claim-1")
        self.assertEqual(payload["mode"], "dual")
        self.assertEqual(payload["activeWorkers"], 1)
        self.assertNotIn(b"bridge-secret", serialized)
        self.assertNotIn(b"api-secret", serialized)

    def test_heartbeat_only_merges_allowlisted_runtime_fields(self):
        transport = FakeTransport([(200, b'{}', {})])
        client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", transport)
        runtime = {"mode": "dual", "maxWorkers": 2, "activeWorkers": 1, "degradedUntil": None, "degradeReason": "rate_limit", "authBlocked": False, "extra": "not-for-worker", "apiKey": "credential-looking-value"}
        original = dict(runtime)

        client.heartbeat(["gpt-image-2"], runtime=runtime)

        payload = json.loads(transport.calls[0][3])
        self.assertEqual(set(payload) - {"models", "timestamp", "claimToken"}, {"mode", "maxWorkers", "activeWorkers", "degradedUntil", "degradeReason", "authBlocked"})
        self.assertNotIn("extra", payload)
        self.assertNotIn("apiKey", payload)
        self.assertEqual(runtime, original)

    @patch('bridge.client.urllib.request.urlopen')
    def test_generate_uses_configured_local_api_timeout(self, open_url):
        payload = base64.b64encode(PNG + b"generated").decode()
        open_url.return_value = FakeUrlResponse(json.dumps({"data": [{"b64_json": payload}]}).encode())
        client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", UrlTransport(), local_api_timeout_seconds=1800)

        self.assertEqual(client.generate("prompt", "gpt-image-2", "square"), PNG + b"generated")

        request = open_url.call_args.args[0]
        self.assertTrue(request.full_url.endswith("/images/generations"))
        self.assertEqual(open_url.call_args.kwargs["timeout"], 1800)

    @patch('bridge.client.urllib.request.urlopen')
    def test_edit_uses_configured_local_api_timeout(self, open_url):
        payload = base64.b64encode(PNG + b"edited").decode()
        open_url.return_value = FakeUrlResponse(json.dumps({"data": [{"b64_json": payload}]}).encode())
        client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", UrlTransport(), local_api_timeout_seconds=1800)

        self.assertEqual(client.edit_images([PNG + b"reference"], "prompt", "gpt-image-2"), PNG + b"edited")

        request = open_url.call_args.args[0]
        self.assertTrue(request.full_url.endswith("/images/edits"))
        self.assertEqual(open_url.call_args.kwargs["timeout"], 1800)

    @patch('bridge.client.urllib.request.urlopen')
    def test_worker_requests_keep_transport_default_timeout(self, open_url):
        open_url.side_effect = [FakeUrlResponse(b'{"step":null}'), FakeUrlResponse(), FakeUrlResponse(b"asset"), FakeUrlResponse()]
        client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", UrlTransport(), local_api_timeout_seconds=1800)

        self.assertIsNone(client.claim())
        client.heartbeat(["gpt-image-2"])
        self.assertEqual(client.download_asset("asset.png"), b"asset")
        client.complete("step-1", PNG)

        self.assertEqual([call.kwargs["timeout"] for call in open_url.call_args_list], [180, 180, 180, 180])
    def test_claim_uses_bridge_key_without_logging_it(self):
        transport = FakeTransport([(200, b'{"step":null}', {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        self.assertIsNone(client.claim())
        self.assertEqual(transport.calls[0][2]["X-Bridge-Key"], "secret")
        self.assertNotIn("secret", repr(client))

    def test_prior_positional_constructor_order_remains_compatible(self):
        result = json.dumps(
            {"data": [{"url": "https://cdn.example/result.png"}]}
        ).encode()
        transport = FakeTransport([
            (200, result, {}),
            (200, PNG + b"downloaded", {"content-type": "image/png"}),
        ])
        validated = []
        validator = validated.append
        hosts = ("cdn.example",)
        client = BridgeClient(
            "https://worker.example",
            "bridge-secret",
            "api-secret",
            transport,
            "http://127.0.0.1:8317/v1",
            validator,
            hosts,
        )

        self.assertEqual(
            client.generate("prompt", "gpt-image-2", "square"),
            PNG + b"downloaded",
        )
        self.assertIs(client.result_url_validator, validator)
        self.assertEqual(client.trusted_result_hosts, hosts)
        self.assertEqual(client.local_api_timeout_seconds, 1800)
        self.assertEqual(validated, ["https://cdn.example/result.png"])

    def test_edit_uploads_product_before_scene(self):
        payload = base64.b64encode(PNG + b"result").decode()
        transport = FakeTransport([(200, json.dumps({"data": [{"b64_json": payload}]}).encode(), {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        self.assertEqual(client.edit(b"product", b"scene", "prompt", "model"), PNG + b"result")
        body = transport.calls[0][3]
        self.assertLess(body.find(b"product"), body.find(b"scene"))

    def test_reads_image_url_result(self):
        first = json.dumps({"data": [{"url": "https://cdn.example/result.png"}]}).encode()
        transport = FakeTransport([(200, first, {}), (200, PNG + b"downloaded", {"content-type": "image/png"})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        self.assertEqual(client.edit(b"p", b"s", "prompt", "model"), PNG + b"downloaded")

    def test_rejects_missing_image_result(self):
        transport = FakeTransport([(200, b'{"data":[{}]}', {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        with self.assertRaises(ImageResultError):
            client.edit(b"p", b"s", "prompt", "model")

    def test_retry_schedule_is_30_then_60_seconds(self):
        self.assertEqual([retry_delay(i) for i in range(4)], [30, 60, 60, 60])

    def test_result_and_failure_are_reported_to_worker(self):
        transport = FakeTransport([(200, b'{"key":"done"}', {}), (200, b'{"accepted":true}', {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        client.complete("step-1", b"png")
        client.fail("step-2", "闄愭祦")
        self.assertTrue(transport.calls[0][1].endswith("/api/bridge/steps/step-1/result"))
        self.assertEqual(json.loads(transport.calls[1][3]), {"error": "闄愭祦"})

    def test_structured_failure_metadata_is_reported(self):
        transport = FakeTransport([(200, b'{"accepted":true}', {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport)
        client.fail("step-2", "unauthorized", "claim", status=401, error_kind="authentication")
        self.assertEqual(json.loads(transport.calls[0][3]), {"error": "unauthorized", "status": 401, "errorKind": "authentication"})



if __name__ == "__main__":
    unittest.main()




