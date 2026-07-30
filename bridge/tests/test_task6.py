import base64
import json
import unittest
from unittest.mock import patch

PNG = b"\x89PNG\r\n\x1a\n"

from bridge.client import BridgeClient
from bridge.prompts import REPLACE_PROMPT
from bridge.runner import process_step


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
    def request(self, method, url, headers=None, body=None):
        self.calls.append((method, url, headers or {}, body))
        return self.responses.pop(0)

class ErrorThenResponseTransport:
    def __init__(self, error, error_count=1):
        self.error = error
        self.error_count = error_count
        self.calls = []
    def request(self, method, url, headers=None, body=None):
        self.calls.append((method, url, headers or {}, body))
        if len(self.calls) <= self.error_count:
            raise self.error
        return 200, b'{"accepted":true}', {}


class ClientTask6Tests(unittest.TestCase):
    def test_generate_posts_json_and_decodes_url(self):
        raw = json.dumps({"data": [{"url": "https://cdn.example/result.png"}]}).encode()
        t = FakeTransport([(200, raw, {}), (200, PNG + b"generated", {"Content-Type":"image/png"})])
        c = BridgeClient("https://worker", "bridge", "api", t, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        self.assertEqual(c.generate("draw", "model", "landscape"), PNG + b"generated")
        method, url, headers, body = t.calls[0]
        self.assertEqual((method, url), ("POST", "http://127.0.0.1:8317/v1/images/generations"))
        self.assertEqual(headers["Authorization"], "Bearer api")
        self.assertEqual(json.loads(body), {"prompt":"draw","model":"model","size":"1536x1024","n":1,"response_format":"b64_json"})

    def test_generate_decodes_base64_and_rejects_source(self):
        encoded = base64.b64encode(PNG + b"image").decode()
        t = FakeTransport([(200, json.dumps({"data":[{"b64_json":encoded}]}).encode(), {})])
        c = BridgeClient("w", "b", "a", t)
        self.assertEqual(c.generate("p", "m", "square"), PNG + b"image")
        with self.assertRaises(ValueError): c.generate("p", "m", "source")
        self.assertEqual(len(t.calls), 1)

    def test_wide_generation_maps_to_supported_landscape_size(self):
        encoded = base64.b64encode(PNG + b"wide").decode()
        t = FakeTransport([(200, json.dumps({"data":[{"b64_json":encoded}]}).encode(), {})])
        c = BridgeClient("w", "b", "a", t)
        self.assertEqual(c.generate("p", "m", "wide"), PNG + b"wide")
        self.assertEqual(json.loads(t.calls[0][3])["size"], "1536x1024")
    def test_edit_images_preserves_exact_reference_order(self):
        encoded = base64.b64encode(PNG + b"image").decode()
        t = FakeTransport([(200, json.dumps({"data":[{"b64_json":encoded}]}).encode(), {})])
        c = BridgeClient("w", "b", "a", t)
        self.assertEqual(c.edit_images([b"REF-B", b"REF-A"], "p", "m", "portrait"), PNG + b"image")
        body = t.calls[0][3]
        self.assertEqual(body.count(b'name="image[]"'), 2)
        self.assertLess(body.find(b"REF-B"), body.find(b"REF-A"))
        self.assertIn(b'name="size"\r\n\r\n1024x1536', body)


class FakeClient:
    def __init__(self, assets=None, error=None, complete_error=None, fail_error=None):
        self.assets, self.error, self.calls = assets or {}, error, []
        self.complete_error, self.fail_error = complete_error, fail_error
    def download_asset(self, key, max_bytes=None): self.calls.append(("download", key)); return self.assets[key]
    def gemini_image(self, images, p, r):
        self.calls.append(("gemini_image", images, p, r))
        if self.error: raise self.error
        if not images: return b"generated"
        if images[0] == b"P": return b"sofa"
        return b"edited"
    def generate(self, p, m, r):
        self.calls.append(("generate", p, m, r))
        if self.error: raise self.error
        return b"generated"
    def edit_images(self, images, p, m, r):
        self.calls.append(("edit_images", images, p, m, r))
        if self.error: raise self.error
        return b"edited"
    def edit(self, product, scene, p, m):
        self.calls.append(("edit", product, scene, p, m)); return b"sofa"
    def complete(self, sid, image):
        self.calls.append(("complete", sid, image))
        if self.complete_error: raise self.complete_error
    def fail(self, sid, error):
        self.calls.append(("fail", sid, error))
        if self.fail_error: raise self.fail_error


class RunnerTask6Tests(unittest.TestCase):
    def test_timeout_failure_reports_transient_upstream_metadata(self):
        transport = ErrorThenResponseTransport(
            TimeoutError("image request timed out"), error_count=2
        )
        client = BridgeClient("https://worker", "bridge", "api", transport)

        with self.assertRaises(TimeoutError):
            process_step(
                client,
                {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"},
                "fallback",
            )

        self.assertEqual(
            json.loads(transport.calls[-1][3]),
            {
                "error": "image request timed out",
                "errorKind": "upstream",
            },
        )

    def test_unexpected_eof_failure_reports_transient_upstream_metadata(self):
        transport = ErrorThenResponseTransport(
            RuntimeError("Unexpected EOF while reading response")
        )
        client = BridgeClient("https://worker", "bridge", "api", transport)

        with self.assertRaises(RuntimeError):
            process_step(
                client,
                {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"},
                "fallback",
            )

        self.assertEqual(
            json.loads(transport.calls[-1][3]),
            {
                "error": "Unexpected EOF while reading response",
                "errorKind": "upstream",
            },
        )

    def test_http_failures_report_status_without_retrying_ordinary_client_errors(self):
        for status, expected_kind in (
            (502, "upstream"),
            (504, "upstream"),
            (413, None),
            (501, None),
            (505, None),
        ):
            with self.subTest(status=status):
                responses = [(status, b"error", {})]
                if status in (502, 504):
                    responses.append((status, b"error", {}))
                responses.append((200, b'{"accepted":true}', {}))
                transport = FakeTransport(responses)
                client = BridgeClient("https://worker", "bridge", "api", transport)

                with self.assertRaisesRegex(RuntimeError, f"HTTP {status}"):
                    process_step(
                        client,
                        {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"},
                        "fallback",
                    )

                payload = json.loads(transport.calls[-1][3])
                self.assertEqual(payload["status"], status)
                if expected_kind is None:
                    self.assertNotIn("errorKind", payload)
                else:
                    self.assertEqual(payload["errorKind"], expected_kind)

    def test_all_three_claim_variants(self):
        g = FakeClient(); process_step(g, {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"}, "fallback")
        self.assertEqual(g.calls, [("generate","p","gpt-image-2","square"),("complete","g",b"generated")])
        with patch("bridge.image_routing.optimize_reference_image", side_effect=lambda image: image):
            r = FakeClient({"b":b"B","a":b"A"}); process_step(r, {"id":"r","taskType":"image_reference_edit","prompt":"p","model":"m","ratio":"source","referenceAssetKeys":["b","a"]}, "fallback")
            self.assertEqual(r.calls, [("download","b"),("download","a"),("edit_images",[b"B",b"A"],"p","gpt-image-2","source"),("complete","r",b"edited")])
            s = FakeClient({"product":b"P","scene":b"S"}); process_step(s, {"id":"s","taskType":"sofa_pipeline","kind":"replace","main_asset_key":"product","source_asset_key":"scene"}, "fallback")
            self.assertEqual(s.calls, [("download","product"),("download","scene"),("edit_images",[b"P",b"S"],REPLACE_PROMPT,"gpt-image-2","source"),("complete","s",b"edited")])

    def test_unknown_fails_once_without_crash(self):
        c = FakeClient(); process_step(c, {"id":"x","taskType":"unknown"}, "fallback")
        self.assertEqual(len(c.calls), 1); self.assertEqual(c.calls[0][0:2], ("fail","x"))

    def test_complete_report_error_does_not_switch_to_fail(self):
        c = FakeClient(complete_error=RuntimeError("complete unavailable"))
        with self.assertRaisesRegex(RuntimeError, "complete unavailable"):
            process_step(c, {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"}, "fallback")
        self.assertEqual([x[0] for x in c.calls].count("complete"), 1)
        self.assertEqual([x[0] for x in c.calls].count("fail"), 0)

    def test_fail_report_error_is_attempted_only_once(self):
        c = FakeClient(error=RuntimeError("processing failed"), fail_error=RuntimeError("fail unavailable"))
        with self.assertRaisesRegex(RuntimeError, "fail unavailable"):
            process_step(c, {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"}, "fallback")
        self.assertEqual([x[0] for x in c.calls].count("fail"), 1)
        self.assertEqual([x[0] for x in c.calls].count("complete"), 0)
    def test_error_fails_once_then_propagates_for_backoff(self):
        c = FakeClient(error=RuntimeError("503 unavailable"))
        with self.assertRaises(RuntimeError): process_step(c, {"id":"g","taskType":"image_generation","prompt":"p","model":"m","ratio":"square"}, "fallback")
        self.assertEqual([x[0] for x in c.calls].count("fail"), 1)
        self.assertEqual([x[0] for x in c.calls].count("complete"), 0)

if __name__ == "__main__": unittest.main()








