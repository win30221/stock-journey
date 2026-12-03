import { planCsvTransactionImport } from '../domain/transaction-import.js';

// Both a file picker and a React component can supply the text and confirmation UI.
export function createCsvImporter({ queue, list, commit, createId, confirmPlan }) {
  return async function importTransactions(readText, generation = queue.generation) {
    const text = await readText();
    return queue.enqueue(async () => {
      const existing = await list();
      if (generation !== queue.generation) return;
      const plan = planCsvTransactionImport(text, existing, createId);
      if (plan.duplicateFile) return { duplicate:true };
      if (!plan.records.length) throw Error(plan.errors.join('\n') || 'CSV 沒有可匯入的交易');
      if ((plan.errors.length || plan.duplicateRows.length) && !await confirmPlan(plan)) return;
      if (generation !== queue.generation) return;
      if (!await commit(plan.records)) return { duplicate:true };
      return { count:plan.records.length, skipped:plan.errors.length };
    }, generation);
  };
}
