import { ageAtYearMonth, isYearMonth } from './retirement.js';

export function readProjectionInputs(fields, currentMonth) {
  const birthMonth = String(fields.birthMonth || '');
  function number(value) {
    return value == null || String(value).trim() === '' ? NaN : Number(value);
  }
  return {
    birthMonth, currentAge:ageAtYearMonth(birthMonth, currentMonth), autoRetirementAge:true,
    otherMonthlyIncome:number(fields.otherMonthlyIncome), monthlyContribution:number(fields.monthlyContribution),
    annualReturnRate:number(fields.annualReturnRate) / 100, withdrawalRate:number(fields.withdrawalRate) / 100,
  };
}

export function validateProjectionValues(values) {
  if (!isYearMonth(values.birthMonth) || !(Number.isFinite(values.currentAge)&&values.currentAge>=18&&values.currentAge<=79)) return {field:'birthMonth',message:'出生年月需對應目前 18 到 79 歲。'};
  if (!(Number.isFinite(values.otherMonthlyIncome)&&values.otherMonthlyIncome>=0&&values.otherMonthlyIncome<=10000000)) return {field:'otherMonthlyIncome',message:'其他月收入請填寫 0 到 1,000 萬元。'};
  if (!(Number.isFinite(values.monthlyContribution)&&values.monthlyContribution>=0&&values.monthlyContribution<=10000000)) return {field:'monthlyContribution',message:'每月投入請填寫 0 到 1,000 萬元。'};
  if (!(values.annualReturnRate>=0&&values.annualReturnRate<=0.2)) return {field:'annualReturnRate',message:'年化總報酬率請填寫 0% 到 20%。'};
  if (!(values.withdrawalRate>=0&&values.withdrawalRate<=0.1)) return {field:'withdrawalRate',message:'賣股提領率請填寫 0% 到 10%。'};
  return null;
}

// Preserve each item's inflation policy, basis month and share of the selected budget.
export function withScenarioExpense(input, expense) {
  if (expense == null) return input;
  const scale = input.currentMonthlyExpense > 0 ? expense / input.currentMonthlyExpense : 0;
  const budgetItems = scale && input.budgetItems?.length
    ? input.budgetItems.map(item => ({ ...item, occurrenceAmount:Number(item.occurrenceAmount) * scale }))
    : [];
  return { ...input, budgetItems, currentMonthlyExpense:expense, expenseBaseMonth:input.currentMonth };
}
