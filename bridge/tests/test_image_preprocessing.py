from io import BytesIO
import unittest

from PIL import Image

from bridge.image_preprocessing import optimize_reference_image


def encoded(mode, size, fmt="PNG", **save):
    stream = BytesIO()
    color = (30, 60, 90, 128) if "A" in mode else (30, 60, 90)
    Image.new(mode, size, color).save(stream, fmt, **save)
    return stream.getvalue()


class ReferenceOptimizationTests(unittest.TestCase):
    def test_large_landscape_is_resized_to_2048_without_changing_ratio(self):
        result = optimize_reference_image(encoded("RGB", (4096, 2048)))

        with Image.open(BytesIO(result)) as image:
            self.assertEqual((2048, 1024), image.size)

    def test_small_unrotated_image_is_returned_unchanged(self):
        source = encoded("RGB", (1200, 800), "JPEG", quality=95)

        self.assertIs(source, optimize_reference_image(source))

    def test_transparent_image_keeps_alpha(self):
        result = optimize_reference_image(encoded("RGBA", (3000, 1500)))

        with Image.open(BytesIO(result)) as image:
            self.assertEqual(("RGBA", (2048, 1024)), (image.mode, image.size))

    def test_exif_orientation_is_normalized_before_resizing(self):
        stream = BytesIO()
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGB", (1200, 1800), (30, 60, 90)).save(
            stream, "JPEG", quality=95, exif=exif
        )

        result = optimize_reference_image(stream.getvalue())

        with Image.open(BytesIO(result)) as image:
            self.assertEqual((1800, 1200), image.size)
            self.assertEqual(1, image.getexif().get(274, 1))

    def test_invalid_image_has_clear_error(self):
        with self.assertRaisesRegex(ValueError, "invalid reference image"):
            optimize_reference_image(b"not-an-image")


if __name__ == "__main__":
    unittest.main()
