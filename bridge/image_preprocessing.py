from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError


MAX_REFERENCE_EDGE = 2048
ORIENTATION_TAG = 274


def optimize_reference_image(
    data: bytes, max_edge: int = MAX_REFERENCE_EDGE
) -> bytes:
    if not isinstance(data, bytes) or not data:
        raise ValueError("invalid reference image")
    try:
        with Image.open(BytesIO(data)) as source:
            orientation = source.getexif().get(ORIENTATION_TAG, 1)
            if max(source.size) <= max_edge and orientation in (None, 1):
                return data
            image = ImageOps.exif_transpose(source)
            image.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError("invalid reference image") from exc

    if max(image.size) > max_edge:
        image.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)

    output = BytesIO()
    has_alpha = image.mode in ("RGBA", "LA") or (
        image.mode == "P" and "transparency" in image.info
    )
    if has_alpha:
        image.convert("RGBA").save(output, "PNG", optimize=True)
    else:
        image.convert("RGB").save(
            output,
            "JPEG",
            quality=95,
            optimize=True,
            progressive=True,
        )
    return output.getvalue()
