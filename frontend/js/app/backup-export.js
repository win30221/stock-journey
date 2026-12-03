import { APP_VERSION, BACKUP_SCHEMA_VERSION, TREND_EVENT_MARKER_SETTINGS } from '../lib/constants.js';
import { normaliseBudgetItems } from '../domain/budget-items.js';
import { normaliseSettings } from './settings.js';

const personalSettings = [
  'id', 'dividendDateBasis', 'retirementBirthMonth', 'retirementBirthMonthConfirmed', 'retirementCurrentAge',
  'retirementTargetAge', 'retirementLifeExpectancy', 'retirementOtherMonthlyIncome', 'retirementMonthlyContribution',
  'retirementAnnualReturnRate', 'retirementInflationRate', 'retirementWithdrawalRate', 'retirementSaleWithdrawalRateVersion',
  'trendTooltipEventLimit', 'showTotalAsset', 'showTotalReturn', 'gainMilestoneInterval',
  ...TREND_EVENT_MARKER_SETTINGS.map(setting => setting.id),
];

export function backupSettings(source, asOfMonth) {
  const values = normaliseSettings(source, { asOfMonth });
  return Object.fromEntries(personalSettings.map(key => [key, values[key]]));
}

export function backupTransaction(transaction) {
  const { id, date, acquisitionType, symbol, quantity, price, fee, importFileFingerprint = null,
    importBatchId, sourceRowNumber, createdAt } = transaction;
  return { id, date, acquisitionType, symbol, quantity, price, fee, importFileFingerprint, importBatchId, sourceRowNumber, createdAt };
}

export function createBackup(data, { asOfMonth, exportedAt }) {
  return {
    schemaVersion:BACKUP_SCHEMA_VERSION, appVersion:APP_VERSION, exportedAt,
    transactions:data.transactions.map(backupTransaction), settings:backupSettings(data.settings[0], asOfMonth),
    budgetPlans:data.budgetPlans, budgetItems:normaliseBudgetItems(data.budgetItems, asOfMonth),
  };
}
