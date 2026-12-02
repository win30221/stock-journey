import { addImportedRecords, patchStoredRecord, clearRecords, getAllRecords, removeRecord, removeRecords, replaceAllRecords, saveRecord, saveRecords } from '../lib/storage.js';

let cloudDataStore = null;
const pendingPersonalWrites = new Set();
function trackPersonalWrite(promise) {
  pendingPersonalWrites.add(promise);
  return promise.finally(() => pendingPersonalWrites.delete(promise));
}
export async function waitForPersonalWrites() {
  while (pendingPersonalWrites.size) await Promise.allSettled([...pendingPersonalWrites]);
}
export function addTransactionImport(records) {
  return trackPersonalWrite(cloudDataStore ? cloudDataStore.addImport(records) : addImportedRecords(records));
}
export function patchBudgetPlan(current, changes) {
  const write = cloudDataStore ? cloudDataStore.patchRecord('budgetPlans', current, changes) : patchStoredRecord('budgetPlans', current, changes);
  return trackPersonalWrite(write);
}

export function useCloudDataStore(store) {
  cloudDataStore = store;
}

export async function readLocalPersonalData() {
  const names = ['transactions', 'settings', 'budgetPlans', 'budgetItems'];
  const values = await Promise.all(names.map(name => getAllRecords(name)));
  return Object.fromEntries(names.map((name, index) => [name, values[index]]));
}

function createBrowserRepository(storeName) {
  const local = {
    list: () => getAllRecords(storeName),
    first: async () => (await getAllRecords(storeName))[0] || null,
    save: value => saveRecord(storeName, value),
    saveMany: values => saveRecords(storeName, values),
    remove: id => removeRecord(storeName, id),
    removeMany: ids => removeRecords(storeName, ids),
    clear: () => clearRecords(storeName),
  };
  return Object.freeze(Object.fromEntries(Object.keys(local).map(method => [method, (...args) => {
    if (storeName === 'marketCache') return local[method](...args);
    const repository = cloudDataStore ? cloudDataStore.repository(storeName) : local;
    const result = repository[method](...args);
    return method === 'list' || method === 'first' ? result : trackPersonalWrite(result);
  }])));
}

// Only this file knows the IndexedDB store names. A future Next.js data adapter
// can implement the same repository methods with fetch/server actions instead.
export const transactionRepository = createBrowserRepository('transactions');
export const settingsRepository = createBrowserRepository('settings');
export const marketCacheRepository = createBrowserRepository('marketCache');
export const budgetPlanRepository = createBrowserRepository('budgetPlans');
export const budgetItemRepository = createBrowserRepository('budgetItems');

export async function replaceBrowserData(data) {
  if (cloudDataStore) {
    await cloudDataStore.replace(data);
    try { await clearRecords('marketCache'); }
    catch (cacheError) { return { cacheError }; }
    return {};

  }
  return replaceAllRecords({
    transactions:data.transactions || [],
    settings:data.settings || [],
    marketCache:data.marketCache || [],
    budgetPlans:data.budgetPlans || [],
    budgetItems:data.budgetItems || [],
  });
}
