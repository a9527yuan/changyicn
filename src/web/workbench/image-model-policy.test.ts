import { describe, expect, it } from "vitest";
import {
  PRIMARY_IMAGE_MODEL,
  resolveImageModelPolicy,
} from "./image-model-policy";

describe("image model policy", () => {
  it("fixes GPT Image 2 as the only production model", () => {
    expect(PRIMARY_IMAGE_MODEL).toBe("gpt-image-2");
  });

  it("is ready only when GPT Image 2 is advertised", () => {
    expect(resolveImageModelPolicy(["gpt-image-2"])).toEqual({
      ready: true,
      primary: "gpt-image-2",
    });
    expect(resolveImageModelPolicy(["gemini-3.1-flash-image"]).ready).toBe(false);
  });
});
