import unittest
from unittest.mock import patch

from bridge.prompts import REPLACE_PROMPT
from bridge.runner import process_step


PNG = b"\x89PNG\r\n\x1a\n"


class FakeClient:
    def __init__(self, assets=None):
        self.assets = assets or {}
        self.completed = []

    def download_asset(self, key, max_bytes=None):
        return self.assets[key]

    def download_assets(self, keys):
        return [self.assets[key] for key in keys]

    def complete(self, step_id, result):
        self.completed.append((step_id, result))

    def fail(self, *args):
        raise AssertionError(args)


class RunnerImageRoutingTests(unittest.TestCase):
    @patch("bridge.runner.render_image", return_value=PNG + b"generated")
    def test_generation_always_uses_router_with_environment_gpt_fallback(
        self, render
    ):
        client = FakeClient()

        process_step(
            client,
            {
                "id": "generation",
                "taskType": "image_generation",
                "prompt": "draw",
                "model": "saved-old-model",
                "ratio": "portrait",
            },
            "gpt-image-2",
        )

        render.assert_called_once_with(
            client, [], "draw", "portrait", "gpt-image-2"
        )
        self.assertEqual(
            client.completed, [("generation", PNG + b"generated")]
        )

    @patch("bridge.runner.render_image", return_value=PNG + b"edited")
    def test_reference_edit_preserves_reference_order_for_router(self, render):
        client = FakeClient({"second": b"SECOND", "first": b"FIRST"})

        process_step(
            client,
            {
                "id": "reference",
                "taskType": "image_reference_edit",
                "prompt": "edit",
                "model": "saved-old-model",
                "ratio": "source",
                "referenceAssetKeys": ["second", "first"],
            },
            "gpt-image-2",
        )

        render.assert_called_once_with(
            client,
            [b"SECOND", b"FIRST"],
            "edit",
            "source",
            "gpt-image-2",
        )

    @patch("bridge.runner.render_image", return_value=PNG + b"sofa")
    def test_sofa_pipeline_routes_product_supports_and_scene_in_order(
        self, render
    ):
        client = FakeClient(
            {
                "product": b"PRODUCT",
                "support": b"SUPPORT",
                "scene": b"SCENE",
            }
        )

        process_step(
            client,
            {
                "id": "sofa",
                "taskType": "sofa_pipeline",
                "kind": "replace",
                "main_asset_key": "product",
                "source_asset_key": "scene",
                "supportReferenceAssetKeys": ["support"],
            },
            "gpt-image-2",
        )

        render.assert_called_once_with(
            client,
            [b"PRODUCT", b"SUPPORT", b"SCENE"],
            REPLACE_PROMPT,
            "source",
            "gpt-image-2",
        )


if __name__ == "__main__":
    unittest.main()
