import { isYearMonth } from './retirement.js';

export function orderedBudgetItems(items) {
  return items.map((item, index) => ({ item, index })).sort((a,b) => {
    const aBucket=a.item.bucket==='NEED'?0:1, bBucket=b.item.bucket==='NEED'?0:1;
    const aOrder=a.item.sortOrder != null && Number.isFinite(Number(a.item.sortOrder)) ? Number(a.item.sortOrder) : a.index;
    const bOrder=b.item.sortOrder != null && Number.isFinite(Number(b.item.sortOrder)) ? Number(b.item.sortOrder) : b.index;
    return aBucket-bBucket || aOrder-bOrder || a.index-b.index;
  }).map(row=>row.item);
}

export function normaliseBudgetItems(items, asOfMonth) {
  const positions = { NEED:0, WANT:0 };
  return orderedBudgetItems(items).map(item => {
    const bucket = item.bucket === 'NEED' ? 'NEED' : 'WANT';
    const timestampMonth = String(item.updatedAt || item.createdAt || '').slice(0, 7);
    const amountBaseMonth = [item.amountBaseMonth, timestampMonth].find(isYearMonth) || asOfMonth;
    return { ...item, bucket, sortOrder:positions[bucket]++, amountBaseMonth };
  });
}

export function budgetItemBaseMonthForSave(item, existing, asOfMonth) {
  const pricingDefaults = { occurrenceAmount:'', calculationMode:'RECURRING', frequency:'MONTHLY', intervalCount:'1', replacementCycleYears:'4' };
  const pricingChanged = existing && Object.keys(pricingDefaults).some(key => String(existing[key] ?? pricingDefaults[key]) !== String(item[key] ?? pricingDefaults[key]));
  return pricingChanged && item.amountBaseMonth === existing.amountBaseMonth ? asOfMonth : item.amountBaseMonth;
}
