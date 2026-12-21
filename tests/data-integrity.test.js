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

test('backup export reads the latest cloud snapshot without rebasing stale edits', async () => {
  const { createCloudDataStore } = await import('../frontend/js/repositories/cloud.js');
  let revision = 1, data = { transactions:[], settings:[], budgetPlans:[], budgetItems:[] };
  const store = createCloudDataStore({ request:async (path, options) => {
    if (!options) return { revision, data };
    assert.equal(options.body.revision, 1);
    throw Object.assign(Error('舊版本'), { status:409 });
  } });
  await store.repository('transactions').list();
  data = { ...data, transactions:[{ id:'second-tab' }] }; revision++;
  assert.deepEqual((await store.readBackup()).transactions, [{ id:'second-tab' }]);
  await assert.rejects(store.repository('transactions').save({ id:'other' }), { status:409 });
});

test('a legacy budget can use the only plan, while explicit orphans and ambiguous plans fail before restore', async () => {
  const { readBackupPayload } = await import('../frontend/js/domain/backup.js');
  const { validateAccountData } = await import('../backend/server/api.mjs');
  const item = {id:'rent',bucket:'NEED',name:'租金',calculationMode:'RECURRING',frequency:'MONTHLY',occurrenceAmount:'18000'};
  const collections = {transactions:[],budgetPlans:[{id:'p'}],budgetItems:[item]};
  const backup = { ...collections,schemaVersion:3,settings:{} };
  assert.equal(readBackupPayload(backup,3,[]).budgetItems[0].planId, 'p');
  assert.equal(JSON.parse(validateAccountData({ ...collections,settings:[] })).budgetItems[0].planId, 'p');
  for (const invalid of [{budgetItems:[{...item,planId:'other'}]}, {budgetPlans:[]}, {budgetPlans:[{id:'p'},{id:'p2'}]}]) {
    assert.throws(() => readBackupPayload({ ...backup,...invalid },3,[]), /計畫/);
    assert.throws(() => validateAccountData({ ...collections,...invalid,settings:[] }), /計畫/);
  }
  assert.equal(item.planId, undefined);
});

test('projection inputs reject blanks and apply the account limits before converting percentages', async () => {
  const { readProjectionInputs, validateProjectionValues } = await import('../frontend/js/domain/projection-input.js');
  const fields = { birthMonth:'1961-11', monthlyContribution:'10000000', otherMonthlyIncome:'0', annualReturnRate:'6', withdrawalRate:'0' };
  const read = changes => readProjectionInputs({ ...fields, ...changes }, '2026-11');
  assert.equal(read({}).currentAge, 65);
  assert.equal(read({}).annualReturnRate, 0.06);
  assert.equal(validateProjectionValues(read({})), null);
  for (const field of ['monthlyContribution', 'otherMonthlyIncome', 'annualReturnRate', 'withdrawalRate']) {
    assert.equal(validateProjectionValues(read({[field]:''})).field, field);
    assert.equal(validateProjectionValues(read({[field]:10000001})).field, field);
  }
});

test('market selection changes stock and month independently of the dashboard and renders cache fields as text', async () => {
  const {createMarketBrowser} = await import('../frontend/js/app/market-browser.js');
  const stock = { symbol:'B', name:'<基金>', prices:['2026-01-09','2025-12-12','2025-10-17'].map(date => ({date,close:10})),
    dividends:[{cash:1,exDate:'<除息日>',paymentDate:'2026-01-01'}] };
  const stocks = [{symbol:'A',prices:[]}, stock];
  const controls = new Map();
  for (const id of ['marketSymbol','marketPriceYear','marketPriceMonth']) {
    controls.set('#'+id, {addEventListener(type, handler) { this.change = value => { this.value = value; handler({target:this}); }; }});
  }
  let html;
  const market = createMarketBrowser({ marketSyncSummary:() => ({rows:[]}), marketCacheDisplayRows:() => stocks,
    cacheFor:symbol => stocks.find(row => row.symbol === symbol), splitEventDetails:() => '',
    repaint:() => { html = market.render(); } });
  market.bind({querySelector:id => controls.get(id)});
  controls.get('#marketSymbol').change('B');
  assert.match(html, /2026-01-09/);
  assert.match(html, /&lt;基金&gt;/);
  assert.match(html, /&lt;除息日&gt;/);
  controls.get('#marketPriceYear').change('2025');
  assert.match(html, /2025-12-12/);
  controls.get('#marketPriceMonth').change('10');
  assert.match(html, /2025-10-17/);
  assert.doesNotMatch(html, /2025-12-12/);
});

test('scenario monthly expenses preserve the real budget mix, price bases, inflation flags and plan', async () => {
  const { withScenarioExpense } = await import('../frontend/js/domain/projection-input.js');
  const { calculateRetirementProjection:project } = await import('../frontend/js/domain/retirement.js');
  const input = {
    currentMonth:'2026-12', birthMonth:'1992-02', autoRetirementAge:true, inflationRate:.02,
    currentAssets:0, annualReturnRate:.06, monthlyContribution:18750, withdrawalRate:.04,
    budgetPlan:{selectedTarget:'NEEDS_ONLY',bufferRateBps:1000},
    budgetItems:[
      {bucket:'NEED', occurrenceAmount:10000, frequency:'MONTHLY', amountBaseMonth:'2025-12'},
      {bucket:'NEED', occurrenceAmount:120000, frequency:'ANNUAL', adjustForInflation:false},
      {bucket:'WANT', occurrenceAmount:5000, frequency:'MONTHLY'},
    ],
  };
  input.currentMonthlyExpense = project(input).currentMonthlyExpense;
  const untouched = structuredClone(input);
  assert.equal(withScenarioExpense(input, null), input);
  const output = project(withScenarioExpense(input, 32680));
  assert.ok(Math.abs(output.currentMonthlyExpense - 32680) < 1e-6);
  const firstYear = (10200 * 1.02 ** (2/12) + 10000) * 32680 / 20200;
  assert.ok(Math.abs(output.series[1].monthlyExpense - firstYear) < 1e-6);
  assert.deepEqual(input, untouched);
  const noBudget = { ...input, budgetItems:[], currentMonthlyExpense:0 };
  assert.equal(project(withScenarioExpense(noBudget, 32680)).currentMonthlyExpense, 32680);
});

test('market trend adjusts splits and reverse splits to the latest quote without rewriting raw rows', async () => {
  const { marketTrendPoints, renderMarketTrend } = await import('../frontend/js/components/market-trend.js');
  const prices = [
    {date:'2026-06-10',close:150}, {date:'2026-05-10',close:75}, {date:'2026-04-10',close:300},
  ];
  const splits = [
    {date:'2026-05-10',ratio:4}, {date:'2026-06-10',ratio:0.5}, {date:'2026-07-10',ratio:3},
  ];
  const original = structuredClone(prices);
  const points = marketTrendPoints(prices, splits);
  assert.deepEqual(points.map(row => row.value), [150,150,150]);
  assert.deepEqual(points.map(row => row.adjusted), [true,true,false]);
  assert.deepEqual(prices, original);
  assert.doesNotMatch(renderMarketTrend(points), /NaN|Infinity/);
  assert.equal(renderMarketTrend([]), '');
});
