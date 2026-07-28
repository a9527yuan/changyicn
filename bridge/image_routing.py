from __future__ import annotations

import http.client
import urllib.error

from bridge.client import LocalApiError
from bridge.gemini_image import GeminiImageResultError


TRANSIENT_STATUSES = {408, 429, 500, 502, 503, 504}


def is_gpt_fallback_eligible(error: Exception) -> bool:
    if isinstance(error, GeminiImageResultError):
        return True
    if isinstance(error, LocalApiError):
        return error.status in TRANSIENT_STATUSES
    if isinstance(error, urllib.error.HTTPError):
        return error.code in TRANSIENT_STATUSES
    return isinstance(
        error,
        (
            TimeoutError,
            ConnectionError,
            http.client.RemoteDisconnected,
            urllib.error.URLError,
        ),
    )


def render_image(
    client,
    images: list[bytes],
    prompt: str,
    ratio: str,
    fallback_model: str,
) -> bytes:
    try:
        return client.gemini_image(images, prompt, ratio)
    except Exception as error:
        if not is_gpt_fallback_eligible(error):
            raise
        if images:
            return client.edit_images(
                images, prompt, fallback_model, ratio
            )
        return client.generate(prompt, fallback_model, ratio)
