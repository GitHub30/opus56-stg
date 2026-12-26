/** A key-value store in IndexedDB. Holds what localStorage cannot: recordings, folder handles, projects. */
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('kurokorec', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kv');
    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants to upgrade or delete the database. Let go of it, and reopen when it is needed again.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      db.onclose = () => (opening = null);
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opening = null;
    throw error;
  }));
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction('kv', mode);
    const request = work(transaction.objectStore('kv'));
    // Writes only count once the transaction is through: a full disk shows up here, not on the request.
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? request.error);
  });
}

const startingWith = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);

export const db = {
  get: <T>(key: string) => run<T | undefined>('readonly', (store) => store.get(key)),
  /** Everything whose key starts with `prefix`. */
  all: <T>(prefix: string) => run<T[]>('readonly', (store) => store.getAll(startingWith(prefix))),
  keys: (prefix: string) => run('readonly', (store) => store.getAllKeys(startingWith(prefix))) as Promise<string[]>,
  put: (key: string, value: unknown) => run('readwrite', (store) => store.put(value, key)),
  remove: (key: string) => run('readwrite', (store) => store.delete(key)),
};
