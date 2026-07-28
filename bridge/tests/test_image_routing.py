import unittest

from bridge.client import LocalApiError
from bridge.gemini_image import GeminiImageResultError
from bridge.image_routing import render_image


PNG = b"\x89PNG\r\n\x1a\n"


class FakeClient:
    def __init__(self, gemini_results):
        self.gemini_results = list(gemini_results)
        self.calls = []

    def gemini_image(self, images, prompt, ratio):
        self.calls.append(("gemini", images, prompt, ratio))
        result = self.gemini_results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    def edit_images(self, images, prompt, model, ratio):
        self.calls.append(("gpt-edit", images, prompt, model, ratio))
        return PNG + b"gpt-edit"

    def generate(self, prompt, model, ratio):
        self.calls.append(("gpt-generate", prompt, model, ratio))
        return PNG + b"gpt-generate"


class ImageRoutingTests(unittest.TestCase):
    def test_returns_gemini_result_without_calling_gpt(self):
        client = FakeClient([PNG + b"gemini"])

        result = render_image(
            client, [PNG + b"reference"], "prompt", "source", "gpt-image-2"
        )

        self.assertEqual(result, PNG + b"gemini")
        self.assertEqual([call[0] for call in client.calls], ["gemini"])

    def test_transient_gemini_failure_falls_back_to_gpt_edit_once(self):
        client = FakeClient([LocalApiError(429, "rate limited")])
        images = [PNG + b"product", PNG + b"scene"]

        result = render_image(
            client, images, "replace", "source", "gpt-image-2"
        )

        self.assertEqual(result, PNG + b"gpt-edit")
        self.assertEqual(
            client.calls,
            [
                ("gemini", images, "replace", "source"),
                ("gpt-edit", images, "replace", "gpt-image-2", "source"),
            ],
        )

    def test_transient_gemini_failure_uses_generation_endpoint_without_refs(self):
        client = FakeClient([TimeoutError("timed out")])

        result = render_image(
            client, [], "draw", "portrait", "gpt-image-2"
        )

        self.assertEqual(result, PNG + b"gpt-generate")
        self.assertEqual(
            [call[0] for call in client.calls],
            ["gemini", "gpt-generate"],
        )

    def test_invalid_or_auth_gemini_errors_do_not_call_gpt(self):
        for status in (400, 401, 403):
            with self.subTest(status=status):
                client = FakeClient([LocalApiError(status, "not retryable")])
                with self.assertRaises(LocalApiError):
                    render_image(
                        client, [], "draw", "square", "gpt-image-2"
                    )
                self.assertEqual(
                    [call[0] for call in client.calls], ["gemini"]
                )

    def test_missing_gemini_image_falls_back_to_gpt(self):
        client = FakeClient(
            [GeminiImageResultError("Gemini response contains no image")]
        )

        result = render_image(
            client, [], "draw", "square", "gpt-image-2"
        )

        self.assertEqual(result, PNG + b"gpt-generate")

    def test_next_step_starts_with_gemini_again_after_fallback(self):
        client = FakeClient(
            [LocalApiError(500, "upstream"), PNG + b"second-gemini"]
        )

        render_image(client, [], "first", "square", "gpt-image-2")
        second = render_image(
            client, [], "second", "square", "gpt-image-2"
        )

        self.assertEqual(second, PNG + b"second-gemini")
        self.assertEqual(
            [call[0] for call in client.calls],
            ["gemini", "gpt-generate", "gemini"],
        )


if __name__ == "__main__":
    unittest.main()
