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


def restore_image_output(data: bytes, source_type: str, width: int, height: int) -> bytes:
    """Resize an edited image to the exact source dimensions and encode its source format."""
    if not isinstance(data, bytes) or not data:
        raise ValueError("invalid edited image")
    if source_type not in ("jpg", "png", "webp"):
        raise ValueError("unsupported source type")
    if not isinstance(width, int) or isinstance(width, bool) or width <= 0:
        raise ValueError("invalid source width")
    if not isinstance(height, int) or isinstance(height, bool) or height <= 0:
        raise ValueError("invalid source height")
    try:
        with Image.open(BytesIO(data)) as source:
            source.load()
            image = source.copy()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError("invalid edited image") from exc
    if image.size != (width, height):
        image = image.resize((width, height), Image.Resampling.LANCZOS)
    output = BytesIO()
    if source_type == "jpg":
        image.convert("RGB").save(output, "JPEG", quality=95, optimize=True, progressive=True)
    elif source_type == "png":
        has_alpha = image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info)
        image.convert("RGBA" if has_alpha else "RGB").save(output, "PNG", optimize=True)
    else:
        has_alpha = image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info)
        image.convert("RGBA" if has_alpha else "RGB").save(output, "WEBP", quality=95, method=6)
    return output.getvalue()
