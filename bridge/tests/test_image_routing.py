from io import BytesIO
import unittest

from PIL import Image

from bridge.image_routing import render_image


PNG = b"\x89PNG\r\n\x1a\n"


def reference(color):
    stream = BytesIO()
    Image.new("RGB", (16, 12), color).save(stream, "PNG")
    return stream.getvalue()


class FakeClient:
    def __init__(self):
        self.calls = []

    def gemini_image(self, *args):
        raise AssertionError("Gemini must not be called")

    def edit_images(self, images, prompt, model, ratio):
        self.calls.append(("edit", images, prompt, model, ratio))
        return PNG + b"edit"

    def generate(self, prompt, model, ratio):
        self.calls.append(("generate", prompt, model, ratio))
        return PNG + b"generate"


class ImageRoutingTests(unittest.TestCase):
    def test_references_go_directly_to_gpt_edit_in_original_order(self):
        client = FakeClient()
        first = reference((255, 0, 0))
        second = reference((0, 255, 0))

        result = render_image(
            client,
            [first, second],
            "replace",
            "source",
            "gpt-image-2",
        )

        self.assertEqual(PNG + b"edit", result)
        self.assertEqual(
            [("edit", [first, second], "replace", "gpt-image-2", "source")],
            client.calls,
        )

    def test_prompt_goes_directly_to_gpt_generation(self):
        client = FakeClient()

        result = render_image(
            client, [], "draw", "portrait", "gpt-image-2"
        )

        self.assertEqual(PNG + b"generate", result)
        self.assertEqual(
            [("generate", "draw", "gpt-image-2", "portrait")],
            client.calls,
        )

    def test_saved_legacy_model_is_ignored_and_gpt_is_forced(self):
        client = FakeClient()

        result = render_image(
            client, [], "draw", "square", "gemini-3.1-flash-image"
        )

        self.assertEqual(PNG + b"generate", result)
        self.assertEqual(
            [("generate", "draw", "gpt-image-2", "square")],
            client.calls,
        )


if __name__ == "__main__":
    unittest.main()
