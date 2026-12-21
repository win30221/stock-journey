const assert = require('node:assert/strict');
const test = require('node:test');
const {createAppFixture} = require('./support/app-fixture.cjs');

test('exact dividend and withdrawal coverage survives percent conversion without masking a real deficit', async () => {
  const { calculateRetirementProjection } = await import('../frontend/js/domain/retirement.js');
  const plan = {
    currentMonth:'2026-09', birthMonth:'1986-09', autoRetirementAge:true, currentAssets:12_000_000,
    currentMonthlyExpense:28_000, annualReturnRate:2.8 / 100, dividendYield:2.8 / 100, withdrawalRate:0,
  };
  const covered = calculateRetirementProjection(plan);
  assert.equal(covered.targetAge, 40);
  assert.equal(covered.onTime, true);
  assert.equal(covered.requiredMonthlyContribution, 0);
  assert.equal(covered.depletedAge, null);
  assert.ok(covered.series.every(row => row.annualWithdrawal === 0 && row.shortfall === 0));

  const mixed = calculateRetirementProjection({
    ...plan, annualReturnRate:3.8 / 100, withdrawalRate:1 / 100, currentMonthlyExpense:38_000,
  });
  assert.equal(mixed.targetAge, 40);
  assert.equal(mixed.series[1].fundedWithdrawal, 120_000);
  assert.ok(mixed.series.every(row => row.shortfall === 0));

  const short = calculateRetirementProjection({ ...plan, currentAssets:plan.currentAssets - 0.01 });
  assert.equal(short.targetAge, 41);
  const fixed = calculateRetirementProjection({ ...plan, autoRetirementAge:false, targetAge:45 });
  assert.equal(fixed.achievedAge, 40);

  const underfunded = calculateRetirementProjection({
    ...plan, autoRetirementAge:false, targetAge:41, currentAssets:plan.currentAssets - 0.01,
    annualReturnRate:0, dividendYield:0, withdrawalRate:2.8 / 100,
  });
  assert.equal(underfunded.onTime, false);
  assert.equal(underfunded.depletedAge, 42);
  assert.ok(underfunded.series[2].shortfall > 0 && underfunded.series[2].shortfall < 0.001);
});

test('shared inflation and per-expense opt-out apply to current and future budgets', async () => {
  const {calculateBudgetSummaryAt,calculateRetirementProjection} = await import('../frontend/js/domain/retirement.js');
  const plan = {selectedTarget:'NEEDS_AND_WANTS',bufferRateBps:0};
  const recurring = {bucket:'NEED',occurrenceAmount:10000,frequency:'MONTHLY',calculationMode:'RECURRING',amountBaseMonth:'2025-09'};
  const fixed = {...recurring,adjustForInflation:false};
  const replacement = {bucket:'WANT',calculationMode:'REPLACEMENT',occurrenceAmount:48000,replacementCycleYears:4,amountBaseMonth:'2025-09',adjustForInflation:false};
  const items = [recurring,fixed,replacement];
  const at = (month,rate,selected=items) => calculateBudgetSummaryAt(plan,selected,{inflationRate:rate,asOfMonth:month});
  assert.equal(Math.round(at('2026-09',0.02).targetMonthly),21200);
  assert.equal(Math.round(at('2027-09',0.02).targetMonthly),21404);
  assert.equal(Math.round(at('2026-09',0.05).targetMonthly),21500);
  assert.equal(at('2027-09',0).targetMonthly,21000);
  assert.equal(Math.round(at('2026-09',0.02,[{...replacement,adjustForInflation:true}]).targetMonthly),1020);
  assert.equal(at('2026-09',0.02,[{...fixed,isActive:false}]).targetMonthly,0);
  const p = calculateRetirementProjection({currentMonth:'2026-09',birthMonth:'1986-09',targetAge:41,lifeExpectancy:43,budgetPlan:plan,budgetItems:items,inflationRate:0.02,annualReturnRate:0,withdrawalRate:0.1,currentAssets:10000000});
  assert.equal(Math.round(p.currentMonthlyExpense),21200);
  assert.equal(Math.round(p.expenseAtTarget),21404);
  assert.equal(Math.round(p.series.find(row=>row.age===43).monthlyExpense),21612);
});
test('default inflation is 2 percent; saved explicit rates including zero are preserved', async () => {
  const {createDefaultSettings,normaliseSettings} = await import('../frontend/js/app/settings.js');
  assert.equal(createDefaultSettings().retirementInflationRate,2);
  for (const saved of [{},{retirementInflationRate:null}]) assert.equal(normaliseSettings(saved,{asOfMonth:'2026-12'}).retirementInflationRate,2);
  for (const rate of [0,3.5,10]) assert.equal(normaliseSettings({retirementInflationRate:rate},{asOfMonth:'2026-12'}).retirementInflationRate,rate);
});
test('backup accepts legacy items and boolean opt-outs, rejects nonboolean values', async () => {
  const {validateBackupPayload} = await import('../frontend/js/domain/backup.js');
  const item={id:'fixed',name:'保險',bucket:'NEED',occurrenceAmount:1000,calculationMode:'RECURRING',frequency:'MONTHLY'};
  const data={schemaVersion:3,transactions:[],settings:{id:'default'},budgetPlans:[{id:'default',selectedTarget:'NEEDS_AND_WANTS',bufferRateBps:0}],budgetItems:[item]};
  assert.equal(validateBackupPayload(data,3,['MANUAL_BUY']),data);
  for (const adjustForInflation of [true,false]) {
    const payload={...data,budgetItems:[{...item,adjustForInflation}]};
    assert.equal(validateBackupPayload(payload,3,['MANUAL_BUY']).budgetItems[0].adjustForInflation,adjustForInflation);
  }
  assert.throws(()=>validateBackupPayload({...data,budgetItems:[{...item,adjustForInflation:'false'}]},3,['MANUAL_BUY']),/通膨調整設定/);
});
test('budget UI defaults to opt-in, preserves fixed expenses and saves boolean values', t => {
  const {run}=createAppFixture(t);
  assert.match(run('budgetEditor()'),/id="budgetAdjustForInflation"[^>]*checked/);
  run(`budgetItems=[{id:'fixed',name:'保險',bucket:'NEED',category:'FOOD',calculationMode:'RECURRING',occurrenceAmount:1000,frequency:'MONTHLY',intervalCount:1,replacementCycleYears:4,amountBaseMonth:'2025-09',adjustForInflation:false}];budgetEditId='fixed';`);
  assert.doesNotMatch(run('budgetEditor()'),/id="budgetAdjustForInflation"[^>]*checked/);
  assert.match(run('budgetItemCard(budgetItems[0],0,1)'),/固定金額 · 不隨通膨/);
  assert.equal(run(`budgetItemFromForm({fields:{calculationMode:'RECURRING'}}).adjustForInflation`),false);
  assert.equal(run(`budgetItemFromForm({fields:{calculationMode:'RECURRING',adjustForInflation:'true'}}).adjustForInflation`),true);
  assert.equal(run(`budgetItemBaseMonthForSave({...budgetItems[0],adjustForInflation:true},budgetItems[0],currentYearMonth())`),'2025-09');
});
test('the budget ring stays empty if no active cost contributes to the chosen target', t => {
  const {run} = createAppFixture(t);
  const summary = () => run('renderBudgetSummary(budgetSummary())');
  assert.match(summary(), /尚未設定/);
  run(`budgetPlans=[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:1000}];
    budgetItems=[
      {name:'房租',bucket:'NEED',frequency:'MONTHLY',occurrenceAmount:12000,isActive:false},
      {name:'旅行',bucket:'WANT',frequency:'ANNUAL',occurrenceAmount:60000,adjustForInflation:false}
    ]`);
  assert.equal(run('currentMonthlyTarget()'), 0);
  assert.match(summary(), /5,000 元/);
  assert.doesNotMatch(summary(), /stroke-dasharray|--covered:|NaN|Infinity/);
  assert.match(summary(), /所選生活線尚無啟用的支出/);
  run("budgetPlans=[{...budgetPlans[0],selectedTarget:'NEEDS_AND_WANTS'}]");
  assert.equal(run('currentMonthlyTarget()'), 5500);
  assert.match(summary(), /5,500 元/);
  assert.match(summary(), /待加入持股/);
  assert.match(summary(), /<circle class="budget-want"/);
  assert.match(summary(), /<circle class="budget-buffer"/);
  assert.doesNotMatch(summary(), /<circle class="budget-need"/);
  assert.doesNotMatch(summary(), /is-excluded|未計入/);
});

test('budget rate is shared and can be saved without a birth date', async t => {
  const {run}=createAppFixture(t);
  const markup=run('livingBudgetPage()');
  const summary=markup.match(/<section class="budget-summary-grid">[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(summary,/budgetInflationRate|<input|<button/);
  assert.match(run('budgetGoalSettingsPanel()'),/id="budgetInflationRate"[^>]*value="2"/);
  assert.doesNotMatch(markup,/budgetInflationForm|>套用<\/button>/);
  await run(`settingsRepository.save=async()=>{};setBudgetInflationRate({value:'3.5'})`);
  assert.equal(run('settings.retirementInflationRate'),3.5);
  assert.match(run('livingBudgetPage()'),/id="budgetInflationRate"[^>]*value="3.5"/);
  await run(`setBudgetInflationRate({value:'0'})`);
  assert.equal(run('settings.retirementInflationRate'),0);
  await assert.rejects(run(`setBudgetInflationRate({value:'11'})`),/年通膨率/);
  assert.equal(run('settings.retirementInflationRate'),0);
});


test('budget preferences use three desktop columns and retain responsive layout', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.resolve(__dirname,'../frontend/styles.css'),'utf8');
  assert.match(css,/\.budget-goal-settings \.settings-preference-grid\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css,/@media \(min-width: 801px\) and \(max-width: 1220px\)\s*\{\s*\.budget-inflation-setting\s*\{\s*grid-column: 1 \/ -1;/);
  assert.match(css,/\.settings-preference-grid\s*\{\s*grid-template-columns: 1fr;/);
});

test('dividend coverage distinguishes missing, near-goal and surplus income on both pages', async () => {
  const {dividendCoverage} = await import('../frontend/js/components/budget-summary.js');
  assert.equal(dividendCoverage(null, 20000).coverage, null);
  assert.equal(dividendCoverage(12000, 0).coverage, null);
  assert.equal(dividendCoverage(0, 20000).label, '0%');
  const near = dividendCoverage(19999, 20000);
  assert.equal(near.reached, false);
  assert.equal(near.label, '&lt;100%');
  assert.ok(near.percent < 100);
  const above = dividendCoverage(29000, 26400);
  assert.equal(above.reached, true);
  assert.equal(above.percent, 100);
  assert.equal(above.label, '109.8%');
});
