import base64
import json
import unittest
from unittest.mock import patch

PNG = b"\x89PNG\r\n\x1a\n"

from bridge.client import BridgeClient, ImageResultError, UrlTransport, retry_delay


class FakeResponse:
    status = 200
    headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, _limit):
        return b'{}'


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
    @patch('bridge.client.urllib.request.urlopen', return_value=FakeResponse())
    def test_url_transport_identifies_bridge_to_cloudflare(self, open_url):
        UrlTransport().request('POST', 'https://app.example.com/api/bridge/heartbeat', {}, b'{}')
        request = open_url.call_args.args[0]
        self.assertEqual(request.get_header('User-agent'), 'Changyi-Local-Image-Bridge/1.0')

    def test_claim_uses_bridge_key_without_logging_it(self):
        transport = FakeTransport([(200, b'{"step":null}', {})])
        client = BridgeClient("https://app.example.com", "secret", "local-api", transport, result_url_validator=lambda url: None, trusted_result_hosts=("cdn.example",))
        self.assertIsNone(client.claim())
        self.assertEqual(transport.calls[0][2]["X-Bridge-Key"], "secret")
        self.assertNotIn("secret", repr(client))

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




