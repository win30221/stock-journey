const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppFixture } = require('./support/app-fixture.cjs');

test('retiring just before a birthday withdraws only for the elapsed month', async () => {
  const { calculateRetirementProjection:project } = await import('../frontend/js/domain/retirement.js');
  const input = { currentMonth:'2026-12', birthMonth:'1986-01', autoRetirementAge:true,
    currentAssets:100000000, currentMonthlyExpense:10000, expenseBaseMonth:'2026-01',
    inflationRate:0.1, annualReturnRate:0.1, withdrawalRate:0.1 };
  const result = project(input);
  assert.equal(result.targetAge, 40);
  const first = result.series[1];
  assert.equal(first.month, '2027-01');
  assert.equal(first.periodMonths, 1);
  assert.equal(first.monthlyExpense, result.currentMonthlyExpense);
  assert.equal(first.annualWithdrawal, result.currentMonthlyExpense);
  assert.equal(result.series[2].periodMonths, 12);
  for (const currentAssets of [0,1]) {
    const covered = project({ ...input, currentAssets, otherMonthlyIncome:20000, inflationRate:0, annualReturnRate:0, withdrawalRate:0 });
    assert.equal(covered.targetAssets, 0);
    assert.equal(covered.targetAge, 40);
  }
});

test('automatic retirement ages round trip through backups and account validation', async () => {
  const { readBackupPayload } = await import('../frontend/js/domain/backup.js');
  const { createDefaultSettings } = await import('../frontend/js/app/settings.js');
  const { validateAccountData } = await import('../backend/server/api.mjs');
  for (const age of [59,60,65,79]) {
    const settings = { ...createDefaultSettings(), retirementBirthMonthConfirmed:true,
      retirementBirthMonth:`${2026-age}-12`, retirementCurrentAge:age };
    const backup = { schemaVersion:3, transactions:[], budgetPlans:[], budgetItems:[], settings };
    assert.deepEqual(readBackupPayload(JSON.parse(JSON.stringify(backup)), 3, []), backup);
    assert.doesNotThrow(() => validateAccountData({ transactions:[], budgetPlans:[], budgetItems:[], settings:[settings] }));
  }
});

test('cash surplus and separate stock ex-dates survive both paths, stale cache is invalidated', async () => {
  const { normaliseMarketDividends, readMarketCache, calculateDividendReceipts, calculateStockDividendChecks } = await import('../frontend/js/domain/dividends.js');
  const { normaliseComparisonDividends } = await import('../frontend/js/domain/comparison.js');
  const raw = [{CashEarningsDistribution:0.4,CashStatutorySurplus:0.6,StockEarningsDistribution:2,StockStatutorySurplus:1,
    CashExDividendTradingDate:'2025-09-30',StockExDividendTradingDate:'2025-10-02',CashDividendPaymentDate:'2025-10-31'}];
  const market = {symbol:'2540',dividends:normaliseMarketDividends(raw),prices:[{date:'2025-09-29'},{date:'2025-10-01'}]};
  const transactions = [{symbol:'2540',date:'2025-09-01',quantity:1000},{symbol:'2540',date:'2025-10-01',quantity:1000}];
  assert.deepEqual(market.dividends, normaliseComparisonDividends(raw));
  assert.equal(calculateDividendReceipts({transactions,marketCaches:[market]})[0].amount,1000);
  assert.equal(calculateStockDividendChecks(transactions,[market])[0].expected,600);
  assert.deepEqual(readMarketCache(market).dividends,[]);
});

test('concurrent budget preferences persist both changes', async t => {
  const {run} = createAppFixture(t);
  await run(`budgetPlans=[{id:'default',bufferRateBps:0,selectedTarget:'NEEDS_AND_WANTS'}];
    Promise.all([setBudgetBuffer(10),setBudgetTargetMode('NEEDS_ONLY')])`);
  const result = await run('budgetPlanRepository.first()');
  assert.equal(result.bufferRateBps,1000);
  assert.equal(result.selectedTarget,'NEEDS_ONLY');
});

test('overlapping CSVs import once and a pre-clear read cannot repopulate transactions', async t => {
  const {run,context} = createAppFixture(t);
  let id=0;
  context.crypto.randomUUID=()=>`t-${++id}`;
  context.csv = 'date,acquisition_type,symbol,quantity,price,fee\n2026-04-01,MANUAL_BUY,0050,10,100,0';
  context.confirm=()=>true;
  run('load=async()=>false; toast=()=>{};');
  await run('Promise.all([importCsv({text:async()=>csv}),importCsv({text:async()=>csv})])');
  assert.equal((await run('transactionRepository.list()')).length,1);
  let resume;
  context.slow = {text:()=>new Promise(resolve=>{resume=resolve;})};
  const importing=run('importCsv(slow)');
  await run('replaceDataSafely(()=>replaceBrowserData({}))');
  resume(context.csv);
  await importing;
  assert.equal((await run('transactionRepository.list()')).length,0);
});

test('persistent quota failure cannot mix old and new collections after restart', async t => {
  const {storage,context,run} = createAppFixture(t);
  await run(`transactionRepository.saveMany(Array.from({length:6},(_,i)=>({id:'old'+i})));`);
  const before=new Map(storage);
  const original=context.localStorage.setItem;
  context.localStorage.setItem=(key,value)=>{
    if(key.endsWith(':budgetItems')) throw Error('儲存空間不足');
    original(key,value);
  };
  await assert.rejects(run("replaceBrowserData({transactions:[],settings:[{id:'new'}],budgetItems:[{id:'new'}]})"), /空間/);
  assert.deepEqual(storage,before);
  assert.equal((await run('transactionRepository.list()')).length,6);
  context.localStorage.setItem=original;
  await run("replaceBrowserData({transactions:[{id:'committed'}]})");
  assert.equal((await run('transactionRepository.list()'))[0].id,'committed');
});

test('cloud replacement distinguishes committed data from a local cleanup error', async t => {
  const {context,run}=createAppFixture(t);
  context.localStorage.removeItem=()=>{throw Error('快取暫時無法清除');};
  run(`globalThis.commits=0;useCloudDataStore({replace:async()=>{commits++;}});`);
  const outcome=await run('replaceBrowserData({})');
  assert.equal(context.commits,1);
  assert.match(outcome.cacheError.message,/快取/);
});
