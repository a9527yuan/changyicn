import { describe, expect, it } from "vitest";
import { InMemoryJobStore } from "./state";

function seededStore() {
  const store = new InMemoryJobStore();
  const job = store.createDraft(["001.png", "002.png"]);
  store.markAssetsReady(job.id);
  return { store, job };
}

describe("job state transitions", () => {
  it("does not claim work before confirmation", () => {
    const store = new InMemoryJobStore();
    const job = store.createDraft(["001.png"]);
    store.markAssetsReady(job.id);
    expect(store.claimNext()).toBeNull();
  });

  it("claims replacement then three angles before moving to next scene", () => {
    const { store, job } = seededStore();
    store.confirm(job.id);
    const claimed: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const step = store.claimNext();
      expect(step).not.toBeNull();
      claimed.push(`${step!.sourceName}:${step!.kind}`);
      store.complete(step!.id, `results/${step!.id}.png`);
    }
    expect(claimed).toEqual([
      "001.png:replace",
      "001.png:front",
      "001.png:side",
      "001.png:wide",
      "002.png:replace",
    ]);
  });

  it("pauses, resumes and stops without losing completed work", () => {
    const { store, job } = seededStore();
    store.confirm(job.id);
    const first = store.claimNext()!;
    store.complete(first.id, "done.png");
    store.pause(job.id);
    expect(store.claimNext()).toBeNull();
    store.resume(job.id);
    expect(store.claimNext()?.kind).toBe("front");
    store.stop(job.id);
    expect(store.claimNext()).toBeNull();
    expect(store.summary(job.id).succeeded).toBe(1);
  });

  it("requeues one failure then records a terminal failure", () => {
    const { store, job } = seededStore();
    store.confirm(job.id);
    const first = store.claimNext()!;
    expect(store.fail(first.id, "限流").status).toBe("pending");
    const retry = store.claimNext()!;
    expect(retry.id).toBe(first.id);
    expect(retry.retryCount).toBe(1);
    expect(store.fail(retry.id, "仍然限流").status).toBe("failed");
    const nextScene = store.claimNext()!;
    expect(nextScene.sourceName).toBe("002.png");
    expect(nextScene.kind).toBe("replace");
    store.complete(nextScene.id, "scene2-replace.png");
    for (let i = 0; i < 3; i += 1) { const step = store.claimNext()!; store.complete(step.id, `scene2-${i}.png`); }
    expect(store.summary(job.id)).toMatchObject({ status: "completed", failed: 1, skipped: 3, succeeded: 4 });
  });
});
