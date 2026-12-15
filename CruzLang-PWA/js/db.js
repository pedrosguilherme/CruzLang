/* Camada de persistência — IndexedDB (sem dependências externas). */

const DB_NAME = 'glossa';
const DB_VERSION = 3;
let dbPromise = null;

function defaultSrs(createdAt = Date.now()) {
  return {
    state: 'new',
    due: createdAt,
    interval: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    step: 0,
    lastReview: 0
  };
}

export function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const database = req.result;
        if (!database.objectStoreNames.contains('books')) {
          database.createObjectStore('books', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('contents')) {
          database.createObjectStore('contents', { keyPath: 'bookId' });
        }
        if (!database.objectStoreNames.contains('progress')) {
          database.createObjectStore('progress', { keyPath: 'bookId' });
        }
        if (!database.objectStoreNames.contains('vocab')) {
          const store = database.createObjectStore('vocab', { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt');
          store.createIndex('bookId', 'bookId');
        }
        if (!database.objectStoreNames.contains('highlights')) {
          const store = database.createObjectStore('highlights', { keyPath: 'id' });
          store.createIndex('bookId', 'bookId');
          store.createIndex('createdAt', 'createdAt');
        }
        if (!database.objectStoreNames.contains('cache')) {
          database.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!database.objectStoreNames.contains('sentences')) {
          const store = database.createObjectStore('sentences', { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt');
          store.createIndex('bookId', 'bookId');
        }

        // Palavras salvas antes da repetição espaçada recebem o estado inicial.
        if (event.oldVersion > 0 && event.oldVersion < 2) {
          const store = req.transaction.objectStore('vocab');
          const cursorReq = store.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            const value = cursor.value || {};
            if (!value.srs) cursor.update({ ...value, srs: defaultSrs(value.createdAt) });
            cursor.continue();
          };
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

export async function get(storeName, key) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAll(storeName) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function put(storeName, value) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error);
  });
}

export async function remove(storeName, key) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function clear(storeName) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function removeWhere(storeName, indexName, value) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const source = indexName && store.indexNames.contains(indexName) ? store.index(indexName) : store;
    const req = indexName && source !== store
      ? source.openCursor(IDBKeyRange.only(value))
      : source.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const record = cursor.value || {};
      if (!indexName || record[indexName] === value) cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getVocab() {
  const items = await getAll('vocab');
  return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function findVocab(word, lang, bookId) {
  const items = await getAll('vocab');
  return items.find(
    (item) => item.word === word && item.lang === lang && item.bookId === bookId
  );
}

export async function deleteBookData(bookId) {
  await Promise.all([
    remove('books', bookId),
    remove('contents', bookId),
    remove('progress', bookId),
    removeWhere('highlights', 'bookId', bookId)
  ]);
}
