// The backend is selected once per page session. A transient IndexedDB failure
// after that is surfaced instead of silently splitting data across two stores.
const DB_NAME = 'stock-retirement-dashboard';
const DB_VERSION = 2;
const LOCAL_PREFIX = 'srd-file-fallback:';
const STORE_NAMES = ['transactions', 'settings', 'marketCache', 'budgetPlans', 'budgetItems'];
let databasePromise = null;
let backendPromise = null;

const ACTIVE_SLOT = LOCAL_PREFIX + 'active';
function activeSlot() { return localStorage.getItem(ACTIVE_SLOT) || ''; }
function localKey(name, slot = activeSlot()) {
  return slot ? LOCAL_PREFIX + slot + ':' + name : LOCAL_PREFIX + name;
}
function withLocalWrite(action) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(DB_NAME + ':local-write', action) : action();
}
function discardSlot(slot) {
  for (const name of STORE_NAMES) {
    try { localStorage.removeItem(localKey(name, slot)); } catch { /* An inactive slot can be reclaimed later. */ }
  }
}
function replaceLocalRecords(recordsByStore) {
  const previous = activeSlot();
  const next = previous === 'a' ? 'b' : 'a';
  // A failed staging write cannot change what a reload sees.
  try {
    for (const name of STORE_NAMES) {
      const value = Object.hasOwn(recordsByStore, name) ? JSON.stringify(recordsByStore[name]) : localStorage.getItem(localKey(name, previous));
      if (value == null) localStorage.removeItem(localKey(name, next));
      else localStorage.setItem(localKey(name, next), value);
    }
    localStorage.setItem(ACTIVE_SLOT, next);
  } catch (error) {
    discardSlot(next);
    throw error;
  }
  discardSlot(previous);
}
function localRead(name) {
  const raw = localStorage.getItem(localKey(name));
  if (raw == null) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) throw Error('collection is not an array');
    return value;
  } catch (error) {
    throw Error(`本機「${name}」資料已損壞，系統已停止讀取以避免覆蓋原始內容`, { cause:error });
  }
}
function localWrite(name, value) { localStorage.setItem(localKey(name), JSON.stringify(value)); }
function canUseIndexedDb() { return typeof indexedDB !== 'undefined' && globalThis.location?.protocol !== 'file:'; }

function openDb() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const name of STORE_NAMES) if (!database.objectStoreNames.contains(name)) database.createObjectStore(name, { keyPath:'id' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); databasePromise = null; backendPromise = null; };
      resolve(database);
    };
    request.onerror = () => { databasePromise = null; reject(request.error); };
  });
  return databasePromise;
}

async function storageBackend() {
  if (!backendPromise) backendPromise = canUseIndexedDb() ? openDb().then(() => 'indexeddb', () => 'local') : Promise.resolve('local');
  return backendPromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || Error('IndexedDB transaction aborted'));
  });
}

async function indexedTransaction(storeNames, mode, action) {
  const database = await openDb();
  const transaction = database.transaction(storeNames, mode);
  const done = transactionDone(transaction);
  let result;
  try {
    result = action(transaction);
  } catch (error) {
    // A synchronous put() failure does not roll back a previously queued clear().
    transaction.abort();
    await done.catch(() => {});
    throw error;
  }
  await done;
  return result;
}

export async function readCollections(names) {
  if (await storageBackend() === 'local') {
    return withLocalWrite(() => Object.fromEntries(names.map(name => [name, localRead(name)])));
  }
  const database = await openDb();
  const tx = database.transaction(names, 'readonly');
  const reads = names.map(name => requestResult(tx.objectStore(name).getAll()));
  const [values] = await Promise.all([Promise.all(reads), transactionDone(tx)]);
  return Object.fromEntries(names.map((name, index) => [name, values[index]]));
}

export async function getAllRecords(name) {
  if (await storageBackend() === 'local') return localRead(name);
  const database = await openDb();
  return requestResult(database.transaction(name, 'readonly').objectStore(name).getAll());
}

export async function saveRecords(name, values) {
  if (await storageBackend() === 'local') return withLocalWrite(() => {
    const rows = localRead(name);
    const byId = new Map(rows.map(row => [row.id, row]));
    values.forEach(value => byId.set(value.id, value));
    localWrite(name, [...byId.values()]);
  });
  await indexedTransaction([name], 'readwrite', transaction => values.forEach(value => transaction.objectStore(name).put(value)));
}

export async function saveRecord(name, value) { return saveRecords(name, [value]); }

export async function addImportedRecords(records) {
  const fingerprint = records[0]?.importFileFingerprint;
  if (!fingerprint) throw Error('CSV 缺少檔案識別');
  const isDuplicate = rows => rows.some(row => row.importFileFingerprint === fingerprint);
  if (await storageBackend() === 'local') return withLocalWrite(() => {
    const rows = localRead('transactions');
    if (isDuplicate(rows)) return false;
    localWrite('transactions', [...rows, ...records]);
    return true;
  });
  let inserted = false;
  await indexedTransaction(['transactions'], 'readwrite', transaction => {
    const store = transaction.objectStore('transactions');
    const read = store.getAll();
    read.onsuccess = () => {
      if (isDuplicate(read.result)) return;
      records.forEach(row => store.add(row));
      inserted = true;
    };
  });
  return inserted;
}

export async function patchStoredRecord(name, fallback, changes) {
  if (await storageBackend() === 'local') return withLocalWrite(() => {
    const rows = new Map(localRead(name).map(record => [record.id, record]));
    const next = { ...(rows.get(fallback.id) || fallback), ...changes };
    rows.set(next.id, next);
    localWrite(name, [...rows.values()]);
    return next;
  });
  let next;
  await indexedTransaction([name], 'readwrite', transaction => {
    const store = transaction.objectStore(name);
    const read = store.get(fallback.id);
    read.onsuccess = () => {
      next = { ...(read.result || fallback), ...changes };
      store.put(next);
    };
  });
  return next;
}

export async function removeRecords(name, ids) {
  if (await storageBackend() === 'local') return withLocalWrite(() => {
    const removed = new Set(ids);
    localWrite(name, localRead(name).filter(row => !removed.has(row.id)));
  });
  await indexedTransaction([name], 'readwrite', transaction => ids.forEach(id => transaction.objectStore(name).delete(id)));
}

export async function removeRecord(name, id) { return removeRecords(name, [id]); }

export async function clearRecords(name) {
  if (await storageBackend() === 'local') return withLocalWrite(() => localStorage.removeItem(localKey(name)));
  await indexedTransaction([name], 'readwrite', transaction => transaction.objectStore(name).clear());
}

export async function replaceAllRecords(recordsByStore) {
  const names = Object.keys(recordsByStore);
  if (names.some(name => !STORE_NAMES.includes(name))) throw Error('Unknown storage collection');
  if (await storageBackend() === 'local') return withLocalWrite(() => replaceLocalRecords(recordsByStore));
  await indexedTransaction(names, 'readwrite', transaction => names.forEach(name => {
    const store = transaction.objectStore(name);
    store.clear();
    recordsByStore[name].forEach(value => store.put(value));
  }));
}
