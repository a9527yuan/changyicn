from __future__ import annotations

from bridge.image_preprocessing import optimize_reference_image


GPT_IMAGE_MODEL = "gpt-image-2"


def render_image(
    client,
    images: list[bytes],
    prompt: str,
    ratio: str,
    model: str = GPT_IMAGE_MODEL,
) -> bytes:
    if images:
        optimized = [optimize_reference_image(image) for image in images]
        return client.edit_images(
            optimized, prompt, GPT_IMAGE_MODEL, ratio
        )
    return client.generate(prompt, GPT_IMAGE_MODEL, ratio)
