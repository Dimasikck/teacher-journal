/**
 * Обёртка над IndexedDB — локальное хранилище данных приложения.
 *
 * Реестры:
 *   records — все сущности (занятия, ученики, группы, платежи, членство, посещаемость, настройки)
 *   outbox  — очередь изменений, ожидающих отправки на сервер
 *   meta    — служебные значения (токен синхронизации, время последней синхронизации)
 *
 * UI всегда читает и пишет сначала сюда, поэтому приложение одинаково работает
 * онлайн и офлайн.
 */

const DB_NAME = 'teacher_journal';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('records')) {
        const store = db.createObjectStore('records', { keyPath: ['entity', 'id'] });
        store.createIndex('byEntity', 'entity', { unique: false });
        store.createIndex('byUpdated', 'updated_at', { unique: false });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const outbox = db.createObjectStore('outbox', { keyPath: 'qid' });
        outbox.createIndex('byTs', 'ts', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function tx(name, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const store = transaction.objectStore(name);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    transaction.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Транзакция прервана'));
  }));
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/* ------------------------------ records ------------------------------ */

export async function putRecord(entity, record) {
  await tx('records', 'readwrite', (store) => store.put({ ...record, entity }));
}

export async function putRecords(entity, records) {
  await tx('records', 'readwrite', (store) => {
    for (const record of records) store.put({ ...record, entity });
  });
}

export async function getRecord(entity, id) {
  const db = await openDB();
  return requestToPromise(db.transaction('records').objectStore('records').get([entity, id]))
    .then((row) => (row ? strip(row) : null));
}

export async function allRecords(entity) {
  const db = await openDB();
  const index = db.transaction('records').objectStore('records').index('byEntity');
  const rows = await requestToPromise(index.getAll(entity));
  return rows.map(strip);
}

export async function deleteRecordHard(entity, id) {
  await tx('records', 'readwrite', (store) => store.delete([entity, id]));
}

export async function clearRecords() {
  await tx('records', 'readwrite', (store) => store.clear());
}

function strip(row) {
  const copy = { ...row };
  delete copy.entity;
  return copy;
}

/* ------------------------------ outbox ------------------------------- */

export async function putOutbox(item) {
  await tx('outbox', 'readwrite', (store) => store.put(item));
}

export async function allOutbox() {
  const db = await openDB();
  const rows = await requestToPromise(db.transaction('outbox').objectStore('outbox').getAll());
  return rows.sort((a, b) => (a.ts > b.ts ? 1 : -1));
}

export async function removeOutbox(qids) {
  await tx('outbox', 'readwrite', (store) => {
    for (const qid of qids) store.delete(qid);
  });
}

export async function countOutbox() {
  const db = await openDB();
  return requestToPromise(db.transaction('outbox').objectStore('outbox').count());
}

export async function clearOutbox() {
  await tx('outbox', 'readwrite', (store) => store.clear());
}

/* ------------------------------- meta -------------------------------- */

export async function getMeta(key, fallback = null) {
  const db = await openDB();
  const row = await requestToPromise(db.transaction('meta').objectStore('meta').get(key));
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  await tx('meta', 'readwrite', (store) => store.put({ key, value }));
}