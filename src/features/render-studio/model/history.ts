export type RenderRecord = {
  id: string;
  createdAt: number;
  caption: string;
  fileName: string;
  image: Blob;
};

export const HISTORY_LIMIT = 12;

export type RenderAction = { add: RenderRecord } | { remove: string };

export function historyScope(projectId: string, ownerId?: string) {
  return JSON.stringify([ownerId ?? null, projectId]);
}

export function updateHistory(records: RenderRecord[], change: RenderAction) {
  if ("remove" in change) return records.filter(r => r.id !== change.remove);
  return [change.add, ...records.filter(r => r.id !== change.add.id)].slice(0, HISTORY_LIMIT);
}

/** 同一项目的读、修改与落盘在同一事务内完成，避免多个标签页同时出图互相覆盖。 */
export function renderHistory(scope: string, change?: RenderAction): Promise<RenderRecord[]> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("studio-render-history", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("projects");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("projects", change ? "readwrite" : "readonly");
      const store = transaction.objectStore("projects");
      const read = store.get(scope);
      let result: RenderRecord[] = [];
      read.onsuccess = () => {
        const current = (read.result ?? []) as RenderRecord[];
        result = change ? updateHistory(current, change) : current;
        if (change) {
          if (result.length) store.put(result, scope);
          else store.delete(scope);
        }
      };
      transaction.oncomplete = () => { db.close(); resolve(result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}
