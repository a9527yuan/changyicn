import type { ReviewTemplateType } from "../../shared/buyer-review";

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const DRAFT_SCHEMA_VERSION = 2;
const DATABASE_NAME = "changyi-wash-studio";
const STORE_NAME = "drafts";
const ACTIVE_DRAFT_ID = "active";
const CLEAR_TOMBSTONE_KEY = `${DATABASE_NAME}:${STORE_NAME}:${ACTIVE_DRAFT_ID}:clear-tombstone:v1`;

export type UploadStatus = "pending" | "uploading" | "uploaded" | "failed";

export type DraftImageAsset = {
  localId: string;
  blob: Blob;
  name: string;
  type: string;
  size: number;
  width: number;
  height: number;
  hash: string;
  selected?: boolean;
  remoteId?: string;
  uploadStatus: UploadStatus;
  uploadError?: string;
};

export type WashDraft = {
  id: "active";
  schemaVersion?: number;
  displayName: string;
  customInstructions: string;
  reviewTemplateType?: ReviewTemplateType;
  submitKey: string;
  jobId?: string;
  confirmed: boolean;
  updatedAt: number;
  product: DraftImageAsset | null;
  supports: DraftImageAsset[];
  scenes: DraftImageAsset[];
};

export type DraftStore = {
  readonly kind: "indexeddb" | "memory";
  load(): Promise<WashDraft | null>;
  save(draft: WashDraft): Promise<void>;
  clear(): Promise<void>;
  cleanup(): Promise<void>;
};

type StoreOptions = {
  indexedDB?: IDBFactory;
  now?: () => number;
  onWarning?: (message: string) => void;
};

let memoryDraft: WashDraft | null = null;
let memoryClearTombstone = false;

function hasClearTombstone(): boolean {
  if (memoryClearTombstone) return true;
  try {
    if (globalThis.localStorage?.getItem(CLEAR_TOMBSTONE_KEY) === "1") {
      memoryClearTombstone = true;
      return true;
    }
  } catch { /* localStorage may be unavailable; keep the in-memory fallback */ }
  return false;
}

function markClearTombstone(): void {
  memoryClearTombstone = true;
  try { globalThis.localStorage?.setItem(CLEAR_TOMBSTONE_KEY, "1"); } catch { /* in-memory fallback remains set */ }
}

function removeClearTombstone(): void {
  memoryClearTombstone = false;
  try { globalThis.localStorage?.removeItem(CLEAR_TOMBSTONE_KEY); } catch { /* persistent delete already succeeded */ }
}

function cloneAsset(asset: DraftImageAsset): DraftImageAsset {
  return { ...asset };
}

function cloneDraft(draft: WashDraft): WashDraft {
  return {
    ...draft,
    reviewTemplateType: ["general", "fabric", "functional", "leather"].includes(draft.reviewTemplateType ?? "") ? draft.reviewTemplateType : "general",
    product: draft.product ? cloneAsset(draft.product) : null,
    supports: draft.supports.map(cloneAsset),
    scenes: draft.scenes.map(cloneAsset),
  };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB unavailable"));
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

function deleteDatabase(factory: IDBFactory): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = factory.deleteDatabase(DATABASE_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("IndexedDB delete failed"));
    request.onblocked = () => reject(new Error("IndexedDB delete blocked"));
  });
}
export function createDraftStore(options: StoreOptions = {}): DraftStore {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  const now = options.now ?? Date.now;
  let useMemory = !factory;
  let warned = false;
  let databasePromise: Promise<IDBDatabase> | null = null;

  const warnFallback = () => {
    if (warned) return;
    warned = true;
    options.onWarning?.("当前浏览器无法使用 IndexedDB，草稿将仅在本页内临时保存。");
  };
  if (useMemory) warnFallback();

  const withDatabase = async <T>(operation: (database: IDBDatabase) => Promise<T>, memory: () => T | Promise<T>): Promise<T> => {
    if (useMemory || !factory) return memory();
    try {
      databasePromise ??= openDatabase(factory);
      return await operation(await databasePromise);
    } catch {
      useMemory = true;
      warnFallback();
      return memory();
    }
  };

  const closeAndResetDatabase = async () => {
    const pending = databasePromise;
    databasePromise = null;
    if (!pending) return;
    try { (await pending).close(); } catch { /* best-effort stale connection reset */ }
  };

  const store: DraftStore = {
    get kind() { return useMemory ? "memory" : "indexeddb"; },
    async load() {
      if (hasClearTombstone()) {
        memoryDraft = null;
        await store.clear();
        return null;
      }
      return withDatabase(async (database) => {
        const transaction = database.transaction(STORE_NAME, "readonly");
        const draft = await requestResult(transaction.objectStore(STORE_NAME).get(ACTIVE_DRAFT_ID)) as WashDraft | undefined;
        await transactionDone(transaction);
        if (!draft) return null;
        if (draft.schemaVersion !== DRAFT_SCHEMA_VERSION) {
          await store.clear();
          return null;
        }
        if (now() - draft.updatedAt > DRAFT_TTL_MS) {
          await store.clear();
          return null;
        }
        return cloneDraft(draft);
      }, () => {
        if (!memoryDraft) return null;
        if (memoryDraft.schemaVersion !== DRAFT_SCHEMA_VERSION) {
          memoryDraft = null;
          return null;
        }
        if (now() - memoryDraft.updatedAt > DRAFT_TTL_MS) {
          memoryDraft = null;
          return null;
        }
        return cloneDraft(memoryDraft);
      });
    },
    async save(draft) {
      const current = { ...draft, schemaVersion: DRAFT_SCHEMA_VERSION };
      await withDatabase(async (database) => {
        const transaction = database.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).put(current);
        await transactionDone(transaction);
      }, () => { memoryDraft = cloneDraft(current); });
    },
    async clear() {
      memoryDraft = null;
      markClearTombstone();
      if (!factory) return;
      await closeAndResetDatabase();
      try {
        const database = await openDatabase(factory);
        databasePromise = Promise.resolve(database);
        const transaction = database.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).delete(ACTIVE_DRAFT_ID);
        await transactionDone(transaction);
        removeClearTombstone();
        useMemory = false;
      } catch {
        useMemory = true;
        warnFallback();
        await closeAndResetDatabase();
        try {
          await deleteDatabase(factory);
          removeClearTombstone();
          useMemory = false;
        } catch {
          markClearTombstone();
        }
      }
    },
    async cleanup() {
      const draft = await store.load();
      if (draft && now() - draft.updatedAt > DRAFT_TTL_MS) await store.clear();
    },
  };
  return store;
}

async function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("无法读取本地文件"));
    reader.readAsArrayBuffer(blob);
  });
}

export async function sha256Blob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blobBytes(blob));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}