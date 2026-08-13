import { beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_SCHEMA_VERSION, DRAFT_TTL_MS, createDraftStore, sha256Blob, type WashDraft } from "./draft-store";

const makeDraft = (updatedAt: number): WashDraft => ({
  id: "active",
  schemaVersion: DRAFT_SCHEMA_VERSION,
  displayName: "客厅批次",
  customInstructions: "保持木扶手",
  submitKey: "stable-submit-key",
  jobId: undefined,
  confirmed: false,
  updatedAt,
  product: {
    localId: "product",
    blob: new Blob(["product"], { type: "image/png" }),
    name: "sofa.png",
    type: "image/png",
    size: 7,
    width: 800,
    height: 600,
    hash: "product-hash",
    uploadStatus: "pending",
  },
  supports: [],
  scenes: [{
    localId: "scene-one",
    blob: new Blob(["scene"], { type: "image/jpeg" }),
    name: "room-1.jpg",
    type: "image/jpeg",
    size: 5,
    width: 1600,
    height: 900,
    hash: "scene-hash",
    selected: true,
    uploadStatus: "pending",
  }],
});

function fakeIndexedDb() {
  let persisted: WashDraft | undefined;
  let failTransactions = false;
  let failDeleteDatabase = false;
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: vi.fn(),
    close: vi.fn(),
    transaction: vi.fn((_storeNames?: string | string[], mode?: IDBTransactionMode) => {
      if (failTransactions && mode === "readwrite") throw new Error("temporary transaction failure");
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        onerror: null as (() => void) | null,
        objectStore: () => ({
          put: (draft: WashDraft) => { persisted = draft; return {} as IDBRequest<IDBValidKey>; },
          delete: () => { persisted = undefined; return {} as IDBRequest<undefined>; },
          get: () => {
            const request = { result: persisted, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
            queueMicrotask(() => request.onsuccess?.());
            return request as unknown as IDBRequest<WashDraft | undefined>;
          },
        }),
      };
      setTimeout(() => transaction.oncomplete?.(), 0);
      return transaction as unknown as IDBTransaction;
    }),
  } as unknown as IDBDatabase;
  const factory = {
    open: vi.fn(() => {
      const request = { result: database, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, onblocked: null as (() => void) | null, onupgradeneeded: null as (() => void) | null };
      queueMicrotask(() => request.onsuccess?.());
      return request as unknown as IDBOpenDBRequest;
    }),
    deleteDatabase: vi.fn(() => {
      const request = { result: undefined, error: failDeleteDatabase ? new Error("temporary database delete failure") : null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, onblocked: null as (() => void) | null };
      queueMicrotask(() => {
        if (failDeleteDatabase) request.onerror?.();
        else { persisted = undefined; request.onsuccess?.(); }
      });
      return request as unknown as IDBOpenDBRequest;
    }),
  } as unknown as IDBFactory;
  return {
    factory,
    database,
    setFailTransactions: (next: boolean) => { failTransactions = next; },
    setFailDeleteDatabase: (next: boolean) => { failDeleteDatabase = next; },
    seed: (draft: WashDraft) => { persisted = draft; },
  };
}
describe("wash draft store", () => {
  beforeEach(() => {
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    localStorage.clear();
  });

  it("computes a stable SHA-256 digest for local duplicate detection", async () => {
    const first = await sha256Blob(new Blob(["same bytes"]));
    const second = await sha256Blob(new Blob(["same bytes"]));
    const different = await sha256Blob(new Blob(["different"]));

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).toBe(first);
    expect(different).not.toBe(first);
  });

  it("clears a legacy active draft once so an old upload cannot lock the new page", async () => {
    const fake = fakeIndexedDb();
    const now = Date.UTC(2026, 6, 26);
    const legacy = makeDraft(now);
    delete legacy.schemaVersion;
    legacy.jobId = "old-stuck-job";
    fake.seed(legacy);

    const store = createDraftStore({ indexedDB: fake.factory, now: () => now });
    expect(await store.load()).toBeNull();
  });

  it("falls back to memory without crashing, warns once, and keeps blobs and upload state", async () => {
    const warning = vi.fn();
    const now = vi.fn(() => Date.UTC(2026, 6, 25));
    const store = createDraftStore({ indexedDB: undefined, now, onWarning: warning });
    const draft = makeDraft(now());
    draft.product!.uploadStatus = "uploaded";
    draft.product!.remoteId = "main";

    await store.save(draft);
    const restored = await store.load();

    expect(store.kind).toBe("memory");
    expect(warning).toHaveBeenCalledTimes(1);
    expect(restored).toMatchObject({ submitKey: "stable-submit-key", product: { uploadStatus: "uploaded", remoteId: "main" } });
    expect(restored?.product?.blob).toBeInstanceOf(Blob);
  });

  it("restores a fresh local draft and removes it only after twenty-four hours", async () => {
    let clock = Date.UTC(2026, 6, 25);
    const store = createDraftStore({ indexedDB: undefined, now: () => clock });
    await store.save(makeDraft(clock));

    clock += DRAFT_TTL_MS;
    await store.cleanup();
    expect(await store.load()).not.toBeNull();

    clock += 1;
    await store.cleanup();
    expect(await store.load()).toBeNull();
    expect(DRAFT_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });
  it("clears persistent IndexedDB after a temporary failure switched the store to memory", async () => {
    const fake = fakeIndexedDb();
    const now = Date.UTC(2026, 6, 25);
    const store = createDraftStore({ indexedDB: fake.factory, now: () => now });
    const stale = makeDraft(now);
    stale.jobId = "stale-job";
    await store.save(stale);

    fake.setFailTransactions(true);
    const memoryOnly = makeDraft(now);
    memoryOnly.jobId = "memory-job";
    await store.save(memoryOnly);
    expect(store.kind).toBe("memory");

    fake.setFailTransactions(false);
    await store.clear();
    const reloaded = createDraftStore({ indexedDB: fake.factory, now: () => now });
    expect(await reloaded.load()).toBeNull();
    expect(fake.database.close).toHaveBeenCalled();
  });  it("persists a clear tombstone across module reloads until IndexedDB deletion succeeds", async () => {
    const tombstoneKey = "changyi-wash-studio:drafts:active:clear-tombstone:v1";
    const fake = fakeIndexedDb();
    const now = Date.UTC(2026, 6, 25);
    const stale = makeDraft(now);
    stale.jobId = "stale-job";
    const store = createDraftStore({ indexedDB: fake.factory, now: () => now });
    await store.save(stale);

    fake.setFailTransactions(true);
    fake.setFailDeleteDatabase(true);
    await store.clear();
    expect(localStorage.getItem(tombstoneKey)).toBe("1");

    vi.resetModules();
    const freshModule = await import("./draft-store");
    const reloaded = freshModule.createDraftStore({ indexedDB: fake.factory, now: () => now });
    expect(await reloaded.load()).toBeNull();
    expect(localStorage.getItem(tombstoneKey)).toBe("1");

    fake.setFailTransactions(false);
    fake.setFailDeleteDatabase(false);
    expect(await reloaded.load()).toBeNull();
    expect(localStorage.getItem(tombstoneKey)).toBeNull();

    vi.resetModules();
    const finalModule = await import("./draft-store");
    expect(await finalModule.createDraftStore({ indexedDB: fake.factory, now: () => now }).load()).toBeNull();
  });});