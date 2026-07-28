from __future__ import annotations

import base64
import binascii
import json

from bridge.client import ImageResultError, MAX_JSON_BYTES, MAX_RESULT_BYTES, PNG_MAGIC, _mime


GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image"


class GeminiImageResultError(ImageResultError):
    pass


def build_request(images: list[bytes], prompt: str, ratio: str) -> bytes:
    parts = [{"text": prompt}]
    for image in images:
        mime_type = _mime(image)
        if mime_type == "application/octet-stream":
            raise GeminiImageResultError("unsupported reference image type")
        parts.append(
            {
                "inlineData": {
                    "mimeType": mime_type,
                    "data": base64.b64encode(image).decode(),
                }
            }
        )

    generation_config = {"responseModalities": ["TEXT", "IMAGE"]}
    ratio_map = {
        "square": "1:1",
        "landscape": "3:2",
        "wide": "3:2",
        "portrait": "2:3",
    }
    if ratio not in ("auto", "source"):
        try:
            aspect_ratio = ratio_map[ratio]
        except KeyError as exc:
            raise ValueError(f"unsupported image ratio: {ratio}") from exc
        generation_config["imageConfig"] = {"aspectRatio": aspect_ratio}

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": generation_config,
    }
    return json.dumps(payload, separators=(",", ":")).encode()


def decode_response(raw: bytes) -> bytes:
    if len(raw) > MAX_JSON_BYTES:
        raise GeminiImageResultError("Gemini image API JSON exceeds 60 MiB")
    try:
        payload = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise GeminiImageResultError("invalid Gemini image API JSON") from exc

    candidates = payload.get("candidates") if isinstance(payload, dict) else None
    if not isinstance(candidates, list):
        raise GeminiImageResultError("Gemini response contains no image")

    for candidate in candidates:
        content = candidate.get("content") if isinstance(candidate, dict) else None
        parts = content.get("parts") if isinstance(content, dict) else None
        if not isinstance(parts, list):
            continue
        for part in parts:
            if not isinstance(part, dict):
                continue
            inline_data = part.get("inlineData")
            if inline_data is None:
                inline_data = part.get("inline_data")
            if not isinstance(inline_data, dict):
                continue
            encoded = inline_data.get("data")
            if not isinstance(encoded, str):
                continue
            try:
                result = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError) as exc:
                raise GeminiImageResultError(
                    "invalid Gemini base64 image result"
                ) from exc
            if len(result) > MAX_RESULT_BYTES:
                raise GeminiImageResultError(
                    "decoded Gemini image exceeds 40 MiB"
                )
            if not result.startswith(PNG_MAGIC):
                raise GeminiImageResultError("Gemini image result is not PNG")
            return result

    raise GeminiImageResultError("Gemini response contains no image")
