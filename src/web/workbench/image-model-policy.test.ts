import { describe, expect, it } from "vitest";
import {
  FALLBACK_IMAGE_MODEL,
  PRIMARY_IMAGE_MODEL,
  resolveImageModelPolicy,
} from "./image-model-policy";

describe("image model policy", () => {
  it("fixes Gemini as primary and GPT as fallback", () => {
    expect(PRIMARY_IMAGE_MODEL).toBe("gemini-3.1-flash-image");
    expect(FALLBACK_IMAGE_MODEL).toBe("gpt-image-2");
  });

  it("is ready only when the Gemini primary model is advertised", () => {
    expect(
      resolveImageModelPolicy(["gpt-image-2", "gemini-3.1-flash-image"])
    ).toEqual({
      ready: true,
      primary: "gemini-3.1-flash-image",
      fallback: "gpt-image-2",
    });
    expect(resolveImageModelPolicy(["gpt-image-2"]).ready).toBe(false);
  });
});
