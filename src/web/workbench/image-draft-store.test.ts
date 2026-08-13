import { beforeEach, describe, expect, it } from "vitest";
import { createImageDraftStore, type StoredImageDraft } from "./image-draft-store";

const draft = (mode: StoredImageDraft["mode"], prompt: string): StoredImageDraft => ({
  mode,
  prompt,
  model: "gpt-image-2",
  count: 1,
  explicitRatio: null,
  references: [],
  updatedAt: Date.now(),
});

describe("image draft store", () => {
  beforeEach(() => {
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  });

  it("keeps reference and prompt drafts independent in memory fallback", async () => {
    const store = createImageDraftStore({ indexedDB: undefined });
    await store.save(draft("reference", "改图要求"));
    await store.save(draft("prompt", "生图要求"));
    expect(await store.load("reference")).toMatchObject({ prompt: "改图要求" });
    expect(await store.load("prompt")).toMatchObject({ prompt: "生图要求" });
    await store.clear("reference");
    expect(await store.load("reference")).toBeNull();
    expect(await store.load("prompt")).toMatchObject({ prompt: "生图要求" });
  });
});
