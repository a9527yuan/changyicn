import { describe, expect, it, vi } from "vitest";
import {
  DownloadStoreError,
  createDownloadStore,
  type PersistedDownloadBatch,
} from "./download-store";

type StoredBatch = PersistedDownloadBatch & { items: Array<PersistedDownloadBatch["items"][number]> };

function batch(overrides: Partial<PersistedDownloadBatch> = {}): PersistedDownloadBatch {
  return {
    id: "batch-1",
    name: "客厅结果",
    createdAt: 100,
    updatedAt: 200,
    state: "running",
    items: [{
      id: "item-1",
      groupName: "客厅",
      jobId: "job-1",
      stepId: "step-1",
      fileName: "result.png",
      order: 1,
      attempts: 2,
      state: "downloading",
      error: "temporary",
    }],
    ...overrides,
  };
}

function fakeIndexedDb() {
  const records = new Map<string, StoredBatch>();
  let failTransactions = false;
  let openedName = "";
  let openedVersion = 0;
  const createdStores: string[] = [];

  const database = {
    objectStoreNames: { contains: (name: string) => createdStores.includes(name) },
    createObjectStore: vi.fn((name: string) => { createdStores.push(name); }),
    transaction: vi.fn((_name: string, _mode: IDBTransactionMode) => {
      if (failTransactions) throw new Error("disk failure");
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        onerror: null as (() => void) | null,
        objectStore: () => ({
          put: (value: StoredBatch) => { records.set(value.id, structuredClone(value)); },
          delete: (id: string) => { records.delete(id); },
          getAll: () => {
            const request = {
              result: Array.from(records.values(), (value) => structuredClone(value)),
              error: null,
              onsuccess: null as (() => void) | null,
              onerror: null as (() => void) | null,
            };
            queueMicrotask(() => request.onsuccess?.());
            return request;
          },
        }),
      };
      queueMicrotask(() => transaction.oncomplete?.());
      return transaction;
    }),
  };

  const factory = {
    open: vi.fn((name: string, version: number) => {
      openedName = name;
      openedVersion = version;
      const request = {
        result: database,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }),
  };

  return {
    factory: factory as unknown as IDBFactory,
    records,
    setFailTransactions(value: boolean) { failTransactions = value; },
    opened: () => ({ name: openedName, version: openedVersion, stores: createdStores }),
  };
}

describe("download store", () => {
  it("saves metadata in changyi-downloads v1 batches without binary payloads", async () => {
    const fake = fakeIndexedDb();
    const store = createDownloadStore({ indexedDB: fake.factory });
    const unsafe = batch();
    (unsafe.items[0] as unknown as Record<string, unknown>).blob = new Blob(["image"]);
    (unsafe.items[0] as unknown as Record<string, unknown>).bytes = new Uint8Array([1, 2]).buffer;

    await store.saveBatch(unsafe);

    expect(fake.opened()).toEqual({ name: "changyi-downloads", version: 1, stores: ["batches"] });
    const serialized = fake.records.get("batch-1");
    expect(serialized).toMatchObject({ id: "batch-1", name: "客厅结果" });
    expect(serialized?.items[0]).not.toHaveProperty("blob");
    expect(serialized?.items[0]).not.toHaveProperty("bytes");
  });

  it("loads recoverable batches and normalizes interrupted work", async () => {
    const fake = fakeIndexedDb();
    const store = createDownloadStore({ indexedDB: fake.factory });
    await store.saveBatch(batch({
      items: [
        batch().items[0],
        { ...batch().items[0], id: "done", state: "succeeded", attempts: 1, error: null },
        { ...batch().items[0], id: "failed", state: "failed", attempts: 4, error: "HTTP 500" },
      ],
    }));

    const [restored] = await store.loadRecoverable();

    expect(restored.state).toBe("waiting-permission");
    expect(restored.items).toEqual([
      expect.objectContaining({ id: "item-1", state: "pending", attempts: 2, error: "temporary" }),
      expect.objectContaining({ id: "done", state: "succeeded", attempts: 1, error: null }),
      expect.objectContaining({ id: "failed", state: "failed", attempts: 4, error: "HTTP 500" }),
    ]);
  });

  it("removes a batch", async () => {
    const fake = fakeIndexedDb();
    const store = createDownloadStore({ indexedDB: fake.factory });
    await store.saveBatch(batch());
    await store.removeBatch("batch-1");
    expect(await store.loadRecoverable()).toEqual([]);
  });

  it("prunes completed and cancelled batches while retaining recoverable ones", async () => {
    const fake = fakeIndexedDb();
    const store = createDownloadStore({ indexedDB: fake.factory });
    await store.saveBatch(batch({ id: "active", state: "paused" }));
    await store.saveBatch(batch({ id: "complete", state: "completed" }));
    await store.saveBatch(batch({ id: "cancelled", state: "cancelled" }));

    expect(await store.pruneCompleted()).toBe(2);
    expect(Array.from(fake.records.keys())).toEqual(["active"]);
  });

  it("rejects with an identifiable error when IndexedDB is unavailable", async () => {
    const store = createDownloadStore({ indexedDB: undefined });
    await expect(store.saveBatch(batch())).rejects.toMatchObject({
      name: "DownloadStoreError",
      code: "indexeddb-unavailable",
    });
  });

  it("rejects with an identifiable error when a transaction fails", async () => {
    const fake = fakeIndexedDb();
    const store = createDownloadStore({ indexedDB: fake.factory });
    fake.setFailTransactions(true);

    await expect(store.saveBatch(batch())).rejects.toBeInstanceOf(DownloadStoreError);
    await expect(store.saveBatch(batch())).rejects.toMatchObject({ code: "transaction-failed" });
  });
});
