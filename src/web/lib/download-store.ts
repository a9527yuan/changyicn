import type { DownloadQueueItem, DownloadQueueState } from "./download-queue";

const DB_NAME = "changyi-downloads";
const DB_VERSION = 1;
const BATCH_STORE = "batches";

export type PersistedBatchState = DownloadQueueState | "waiting-permission";
export type PersistedDownloadItem = Omit<DownloadQueueItem, "error"> & { error: string | null };
export type PersistedDownloadBatch = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  state: PersistedBatchState;
  items: PersistedDownloadItem[];
};

export type DownloadStoreErrorCode = "indexeddb-unavailable" | "open-failed" | "transaction-failed";

export class DownloadStoreError extends Error {
  constructor(readonly code: DownloadStoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DownloadStoreError";
  }
}

type StoreEnvironment = { indexedDB?: IDBFactory };

function persistedItem(item: PersistedDownloadBatch["items"][number]): PersistedDownloadItem {
  return {
    id: item.id,
    groupName: item.groupName,
    jobId: item.jobId,
    stepId: item.stepId,
    fileName: item.fileName,
    order: item.order,
    downloadable: item.downloadable,
    expired: item.expired,
    attempts: item.attempts,
    state: item.state,
    error: item.error == null ? null : String(item.error),
  };
}

function persistedBatch(batch: PersistedDownloadBatch): PersistedDownloadBatch {
  return {
    id: batch.id,
    name: batch.name,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
    state: batch.state,
    items: batch.items.map(persistedItem),
  };
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new DownloadStoreError("transaction-failed", "Download metadata transaction aborted", { cause: transaction.error }));
    transaction.onerror = () => reject(new DownloadStoreError("transaction-failed", "Download metadata transaction failed", { cause: transaction.error }));
  });
}

export function createDownloadStore(environment: StoreEnvironment = { indexedDB: globalThis.indexedDB }) {
  let databasePromise: Promise<IDBDatabase> | null = null;

  const database = (): Promise<IDBDatabase> => {
    if (!environment.indexedDB) return Promise.reject(new DownloadStoreError("indexeddb-unavailable", "IndexedDB is unavailable"));
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = environment.indexedDB!.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(BATCH_STORE)) request.result.createObjectStore(BATCH_STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new DownloadStoreError("open-failed", "Unable to open download metadata", { cause: request.error }));
      request.onblocked = () => reject(new DownloadStoreError("open-failed", "Download metadata upgrade is blocked"));
    });
    return databasePromise;
  };

  const run = async (mode: IDBTransactionMode, operation: (store: IDBObjectStore) => void): Promise<void> => {
    try {
      const db = await database();
      const transaction = db.transaction(BATCH_STORE, mode);
      const done = transactionDone(transaction);
      operation(transaction.objectStore(BATCH_STORE));
      await done;
    } catch (error) {
      if (error instanceof DownloadStoreError) throw error;
      throw new DownloadStoreError("transaction-failed", "Download metadata transaction failed", { cause: error });
    }
  };

  const loadAll = async (): Promise<PersistedDownloadBatch[]> => {
    const db = await database();
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try { transaction = db.transaction(BATCH_STORE, "readonly"); }
      catch (error) { reject(new DownloadStoreError("transaction-failed", "Download metadata transaction failed", { cause: error })); return; }
      const request = transaction.objectStore(BATCH_STORE).getAll();
      request.onsuccess = () => resolve((request.result as PersistedDownloadBatch[]).map(persistedBatch));
      request.onerror = () => reject(new DownloadStoreError("transaction-failed", "Unable to read download metadata", { cause: request.error }));
    });
  };

  return {
    saveBatch(batch: PersistedDownloadBatch): Promise<void> {
      return run("readwrite", (store) => { store.put(persistedBatch(batch)); });
    },
    async loadRecoverable(): Promise<PersistedDownloadBatch[]> {
      const batches = await loadAll();
      return batches
        .filter((batch) => batch.state !== "completed" && batch.state !== "cancelled")
        .map((batch) => ({
          ...batch,
          state: batch.state === "running" ? "waiting-permission" : batch.state,
          items: batch.items.map((item) => item.state === "downloading" || item.state === "waiting"
            ? { ...item, state: "pending" }
            : item),
        }));
    },
    removeBatch(id: string): Promise<void> {
      return run("readwrite", (store) => { store.delete(id); });
    },
    async pruneCompleted(): Promise<number> {
      const removable = (await loadAll()).filter((batch) => batch.state === "completed" || batch.state === "cancelled");
      if (!removable.length) return 0;
      await run("readwrite", (store) => { for (const batch of removable) store.delete(batch.id); });
      return removable.length;
    },
  };
}
