import base64
import json
import unittest

from bridge.client import BridgeClient


PNG = b"\x89PNG\r\n\x1a\n"


class FakeTransport:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def request(self, method, url, headers=None, body=None):
        self.calls.append((method, url, headers or {}, body))
        return self.response


def image_response(result=PNG + b"result"):
    encoded = base64.b64encode(result).decode()
    return {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {
                            "inlineData": {
                                "mimeType": "image/png",
                                "data": encoded,
                            }
                        }
                    ]
                }
            }
        ]
    }


class GeminiImageClientTests(unittest.TestCase):
    def test_posts_native_gemini_request_with_ordered_images(self):
        transport = FakeTransport(
            (200, json.dumps(image_response()).encode(), {})
        )
        client = BridgeClient("w", "b", "api-key", transport)

        result = client.gemini_image(
            [PNG + b"one", PNG + b"two"], "replace", "source"
        )

        self.assertEqual(result, PNG + b"result")
        method, url, headers, raw = transport.calls[0]
        self.assertEqual(method, "POST")
        self.assertEqual(
            url,
            "http://127.0.0.1:8317/v1beta/models/"
            "gemini-3.1-flash-image:generateContent",
        )
        self.assertEqual(headers["x-goog-api-key"], "api-key")
        body = json.loads(raw)
        parts = body["contents"][0]["parts"]
        self.assertEqual(parts[0], {"text": "replace"})
        self.assertEqual(
            [part["inlineData"]["data"] for part in parts[1:]],
            [
                base64.b64encode(PNG + b"one").decode(),
                base64.b64encode(PNG + b"two").decode(),
            ],
        )
        self.assertEqual(
            body["generationConfig"]["responseModalities"],
            ["TEXT", "IMAGE"],
        )
        self.assertNotIn("imageConfig", body["generationConfig"])

    def test_rejects_native_response_without_an_image(self):
        transport = FakeTransport(
            (
                200,
                b'{"candidates":[{"content":{"parts":[{"text":"no image"}]}}]}',
                {},
            )
        )
        client = BridgeClient("w", "b", "a", transport)

        with self.assertRaisesRegex(Exception, "no image"):
            client.gemini_image([], "draw", "auto")

    def test_preserves_each_reference_mime_type(self):
        transport = FakeTransport(
            (200, json.dumps(image_response()).encode(), {})
        )
        client = BridgeClient("w", "b", "a", transport)

        client.gemini_image(
            [b"\xff\xd8\xffjpeg", b"RIFF1234WEBPwebp"],
            "p",
            "source",
        )

        parts = json.loads(transport.calls[0][3])["contents"][0]["parts"][1:]
        self.assertEqual(
            [part["inlineData"]["mimeType"] for part in parts],
            ["image/jpeg", "image/webp"],
        )

    def test_maps_explicit_ratio_to_gemini_image_config(self):
        transport = FakeTransport(
            (200, json.dumps(image_response()).encode(), {})
        )
        client = BridgeClient("w", "b", "a", transport)

        client.gemini_image([], "draw", "portrait")

        config = json.loads(transport.calls[0][3])["generationConfig"]
        self.assertEqual(config["imageConfig"], {"aspectRatio": "2:3"})


if __name__ == "__main__":
    unittest.main()
