from io import BytesIO
import unittest
from unittest.mock import patch

from PIL import Image

from bridge.image_preprocessing import restore_image_output
from bridge.prompts import WATERMARK_REMOVAL_PROMPT
from bridge.runner import process_step, validate_step


def encoded(fmt="PNG", size=(12, 8), mode="RGB"):
    stream = BytesIO()
    Image.new(mode, size, (20, 40, 60, 128) if "A" in mode else (20, 40, 60)).save(stream, fmt)
    return stream.getvalue()


class FakeClient:
    def __init__(self, source):
        self.source = source
        self.completed = []

    def download_asset(self, key, max_bytes=None):
        assert key == "private/source"
        return self.source

    def complete(self, step_id, result, content_type=None):
        self.completed.append((step_id, result, content_type))

    def fail(self, *args):
        raise AssertionError(args)


class WatermarkRemovalTests(unittest.TestCase):
    def test_restore_preserves_exact_dimensions_and_jpeg_format(self):
        result = restore_image_output(encoded(size=(20, 10)), "jpg", 7, 5)
        with Image.open(BytesIO(result)) as image:
            self.assertEqual(image.size, (7, 5))
            self.assertEqual(image.format, "JPEG")
            self.assertEqual(image.mode, "RGB")

    def test_restore_preserves_png_alpha_capability(self):
        result = restore_image_output(encoded(mode="RGBA"), "png", 9, 6)
        with Image.open(BytesIO(result)) as image:
            self.assertEqual(image.size, (9, 6))
            self.assertEqual(image.format, "PNG")
            self.assertEqual(image.mode, "RGBA")

    def test_validate_rejects_unsupported_source_type(self):
        with self.assertRaisesRegex(ValueError, "sourceType"):
            validate_step({"id": "s", "taskType": "watermark_removal", "sourceAssetKey": "private/source", "sourceType": "gif", "sourceWidth": 10, "sourceHeight": 10, "outputName": "x.gif"})

    @patch("bridge.runner.render_image", return_value=encoded(size=(18, 12)))
    def test_process_uses_fixed_prompt_and_reports_original_content_type(self, render):
        client = FakeClient(encoded("JPEG", (7, 5)))
        step = {"id": "s", "taskType": "watermark_removal", "sourceAssetKey": "private/source", "sourceType": "image/jpeg", "sourceWidth": 7, "sourceHeight": 5, "outputName": "photo.jpg"}
        self.assertTrue(process_step(client, step, "gpt-image-2"))
        render.assert_called_once_with(client, [client.source], WATERMARK_REMOVAL_PROMPT, "source", "gpt-image-2")
        self.assertEqual(client.completed[0][2], "image/jpeg")
        with Image.open(BytesIO(client.completed[0][1])) as image:
            self.assertEqual((image.format, image.size), ("JPEG", (7, 5)))


if __name__ == "__main__":
    unittest.main()
