import type { ImageRatio } from "./types";

export type StoredImageDraft = {
  mode: "reference" | "prompt";
  prompt: string;
  model: string;
  count: number;
  explicitRatio: ImageRatio | null;
  references: Array<{
    localId: string;
    name: string;
    hash: string;
    type: string;
    lastModified: number;
    blob: Blob;
  }>;
  updatedAt: number;
};

export type ImageDraftStore = {
  load(mode: StoredImageDraft["mode"]): Promise<StoredImageDraft | null>;
  save(draft: StoredImageDraft): Promise<void>;
  clear(mode: StoredImageDraft["mode"]): Promise<void>;
};

type Options = { indexedDB?: IDBFactory };
const DATABASE_NAME = "changyi-image-studio";
const STORE_NAME = "drafts";
const memory = new Map<StoredImageDraft["mode"], StoredImageDraft>();

function clone(draft: StoredImageDraft): StoredImageDraft {
  return { ...draft, references: draft.references.map((reference) => ({ ...reference })) };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: "mode" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB unavailable"));
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

export function createImageDraftStore(options: Options = {}): ImageDraftStore {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  let database: Promise<IDBDatabase> | null = null;
  let memoryOnly = !factory;
  const withStore = async <T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore, transaction: IDBTransaction) => Promise<T>,
    fallback: () => T | Promise<T>,
  ): Promise<T> => {
    if (memoryOnly || !factory) return fallback();
    try {
      database ??= openDatabase(factory);
      const transaction = (await database).transaction(STORE_NAME, mode);
      return await operation(transaction.objectStore(STORE_NAME), transaction);
    } catch {
      memoryOnly = true;
      return fallback();
    }
  };

  return {
    load(mode) {
      return withStore("readonly", async (store, transaction) => {
        const result = await requestResult(store.get(mode)) as StoredImageDraft | undefined;
        await transactionDone(transaction);
        return result ? clone(result) : null;
      }, () => memory.has(mode) ? clone(memory.get(mode)!) : null);
    },
    save(draft) {
      return withStore("readwrite", async (store, transaction) => {
        store.put(draft);
        await transactionDone(transaction);
      }, () => { memory.set(draft.mode, clone(draft)); });
    },
    clear(mode) {
      return withStore("readwrite", async (store, transaction) => {
        store.delete(mode);
        await transactionDone(transaction);
      }, () => { memory.delete(mode); });
    },
  };
}
