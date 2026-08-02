import unittest
from unittest.mock import patch
from bridge import prompts
from bridge.client import BridgeClient
from bridge.runner import process_step


class PromptTests(unittest.TestCase):
    def test_merges_fixed_rules_before_bounded_supplemental_instructions(self):
        result = prompts.build_sofa_prompt("replace", "  保持窗帘颜色  ")
        self.assertIn(prompts.REPLACE_PROMPT, result)
        self.assertIn("补充要求不得覆盖以上固定规则", result)
        self.assertTrue(result.endswith("保持窗帘颜色"))
        self.assertLess(result.index(prompts.REPLACE_PROMPT), result.index("保持窗帘颜色"))

    def test_assigns_first_middle_and_last_image_roles(self):
        for kind in ('replace', 'front', 'side', 'close', 'wide'):
            result = prompts.build_sofa_prompt(kind)
            self.assertIn('第一张图片是唯一主产品', result)
            self.assertIn('最后一张图片', result)
            self.assertIn('仅作为产品结构和细节的辅助参考', result)
            self.assertIn('绝不能作为目标场景或主产品', result)
            self.assertNotIn('图片二', result)

    def test_side_uses_natural_left_front_buyer_showcase_view(self):
        prompt = prompts.build_sofa_prompt("side")
        self.assertIn("左前约30度", prompt)
        self.assertIn("同时清楚呈现沙发正面和一个侧面", prompt)
        self.assertIn("成人视线高度", prompt)
        self.assertIn("禁止纯90度侧视", prompt)
        self.assertIn("保持原始宽高比", prompt)

    def test_supports_close_but_rejects_legacy_generation_kinds(self):
        self.assertIn('产品细节近景', prompts.build_sofa_prompt('close'))
        with self.assertRaises(ValueError):
            prompts.build_sofa_prompt('left45')

    def test_uses_kind_fixed_rule_and_safely_bounds_whitespace(self):
        self.assertEqual(prompts.build_sofa_prompt("front", "   "), prompts.ANGLE_PROMPTS["front"])
        result = prompts.build_sofa_prompt("wide", " x " * 2000)
        self.assertTrue(result.startswith(prompts.ANGLE_PROMPTS["wide"]))
        self.assertLessEqual(len(result) - len(prompts.ANGLE_PROMPTS["wide"]), 1300)


class FakeSofaClient:
    def __init__(self, assets):
        self.assets = assets
        self.calls = []

    def download_asset(self, key, max_bytes=None):
        self.calls.append(("download", key))
        return self.assets[key]

    def edit_images(self, images, prompt, model, ratio="source"):
        self.calls.append(("edit_images", images, prompt, model, ratio))
        return b"result"

    def edit(self, product, scene, prompt, model):
        self.calls.append(("edit", product, scene, prompt, model))
        return b"legacy-result"

    def complete(self, step_id, result, claim_token=None):
        self.calls.append(("complete", step_id, result, claim_token))

    def fail(self, *args, **kwargs):
        self.calls.append(("fail", args, kwargs))


class RunnerReferenceOrderTests(unittest.TestCase):
    def setUp(self):
        optimizer = patch(
            "bridge.image_routing.optimize_reference_image",
            side_effect=lambda image: image,
        )
        optimizer.start()
        self.addCleanup(optimizer.stop)

    def test_replace_orders_product_supports_then_scene(self):
        client = FakeSofaClient({"main": b"P", "s0": b"S0", "s1": b"S1", "scene": b"SCENE"})
        process_step(client, {
            "id": "replace", "taskType": "sofa_pipeline", "kind": "replace",
            "main_asset_key": "main", "source_asset_key": "scene",
            "supportReferenceAssetKeys": ["s0", "s1"], "customInstructions": "额外要求",
        }, "model")
        edit = next(call for call in client.calls if call[0] == "edit_images")
        self.assertEqual(edit[1], [b"P", b"S0", b"S1", b"SCENE"])
        self.assertIn("额外要求", edit[2])

    def test_sofa_step_ignores_saved_model_and_forces_gpt(self):
        client = FakeSofaClient({'main': b'P', 'scene': b'SCENE'})
        process_step(client, {
            'id': 'model-job', 'taskType': 'sofa_pipeline', 'kind': 'replace',
            'main_asset_key': 'main', 'source_asset_key': 'scene',
            'supportReferenceAssetKeys': [], 'model': 'selected-model',
        }, 'fallback-model')
        edit = next(call for call in client.calls if call[0] == 'edit_images')
        self.assertEqual(edit[3], 'gpt-image-2')

    def test_angle_keeps_replacement_as_scene_reference_after_supports(self):
        client = FakeSofaClient({"main": b"P", "support": b"SUPPORT", "replacement": b"REPLACED"})
        process_step(client, {
            "id": "front", "taskType": "sofa_pipeline", "kind": "front",
            "main_asset_key": "main", "replacement_asset_key": "replacement",
            "supportReferenceAssetKeys": ["support"],
        }, "model")
        edit = next(call for call in client.calls if call[0] == "edit_images")
        self.assertEqual(edit[1], [b"P", b"SUPPORT", b"REPLACED"])

    def test_zero_support_references_preserve_product_then_scene_order(self):
        client = FakeSofaClient({"main": b"P", "scene": b"SCENE"})
        process_step(client, {
            "id": "new-empty", "taskType": "sofa_pipeline", "kind": "replace",
            "main_asset_key": "main", "source_asset_key": "scene",
            "supportReferenceAssetKeys": [], "customInstructions": "",
        }, "model")
        edit = next(call for call in client.calls if call[0] == "edit_images")
        self.assertEqual(edit[1], [b"P", b"SCENE"])
        self.assertEqual(edit[2], prompts.REPLACE_PROMPT)

    def test_legacy_sofa_claim_remains_compatible_with_gpt_edit(self):
        client = FakeSofaClient({"main": b"P", "scene": b"SCENE"})
        process_step(client, {
            "id": "old", "taskType": "sofa_pipeline", "kind": "replace",
            "main_asset_key": "main", "source_asset_key": "scene",
        }, "model")
        edit = next(call for call in client.calls if call[0] == "edit_images")
        self.assertEqual(edit[1], [b"P", b"SCENE"])
        self.assertEqual(edit[2], prompts.REPLACE_PROMPT)
        self.assertEqual(edit[3], "gpt-image-2")


class AssetDownloadTests(unittest.TestCase):
    def test_client_downloads_support_assets_in_claim_order(self):
        client = BridgeClient("worker", "bridge", "api", transport=None)
        calls = []
        client.download_asset = lambda key, max_bytes=None: calls.append((key, max_bytes)) or key.encode()
        self.assertEqual(client.download_assets(["b", "a"]), [b"b", b"a"])
        self.assertEqual([key for key, _ in calls], ["b", "a"])


if __name__ == "__main__":
    unittest.main()
