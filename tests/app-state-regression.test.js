const assert=require('node:assert/strict');
const test=require('node:test');
const {createAppFixture}=require('./support/app-fixture.cjs');

function settingsControls(f) {
  const values={trendTooltipEventLimit:'9',gainMilestoneInterval:'200'};
  const switches=['showTotalAsset','showTotalReturn','showNewStockMarker','showManualBuyMarker','showRecurringInvestmentMarker','showDividendReinvestmentMarker','showStockDividendMarker'];
  const controls=Object.entries(values).map(([id,value])=>Object.assign(f.element(id),{value,type:'number'}));
  controls.push(...switches.map(id=>Object.assign(f.element(id),{checked:false,type:'checkbox'})));
  f.element('settingsSaveStatus');
  f.collections.set('[data-setting-control]',controls);
  return controls;
}

test('settings input is captured before navigation and does not revert hidden controls to defaults',async t=>{
  const f=createAppFixture(t);settingsControls(f);
  f.run('render=()=>{};bind();');
  f.nodes.get('#trendTooltipEventLimit').fire('input');
  f.run("navigateToPage('overview')");
  for(const [selector] of f.nodes)if(selector!=='#root')f.nodes.delete(selector);
  await f.run("saveSettingsPatch({dividendDateBasis:'EX_DIVIDEND_DATE'})");
  await f.run('chartSettingsAutosave.flush()');
  const saved=JSON.parse(f.storage.get('srd-file-fallback:settings'))[0];
  assert.equal(saved.dividendDateBasis,'EX_DIVIDEND_DATE');
  assert.equal(saved.trendTooltipEventLimit,9);
  assert.equal(saved.gainMilestoneInterval,2000000);
  assert.equal(saved.showTotalAsset,false);assert.equal(saved.showTotalReturn,false);
  assert.equal(saved.showStockDividendMarker,false);
});

test('maintenance rejects new autosave input while old operations are being cancelled',async t=>{
  const f=createAppFixture(t);settingsControls(f);f.run('bind();dataMaintenance=true;');
  f.nodes.get('#trendTooltipEventLimit').fire('input');
  f.run('dataMaintenance=false;');await f.run('chartSettingsAutosave.flush()');
  assert.equal(f.storage.has('srd-file-fallback:settings'),false);
});

test('a failed transaction save retains its editor, reports failure and re-enables submit',async t=>{
  const f=createAppFixture(t),form=f.element('transactionForm'),submit=f.element('saveTransaction');submit.tagName='BUTTON';
  const dialog=f.element('transactionDialog');
  f.nodes.set('[role="dialog"][aria-modal="true"]',dialog);
  form.tagName='FORM';form.fields={date:'2026-09-01',symbol:'0050',acquisitionType:'MANUAL_BUY',quantity:'10',price:'100',fee:'0'};
  form.querySelector=()=>submit;
  f.context.localStorage.setItem=()=>{throw Error('儲存空間不足');};
  f.run('transactionModalOpen=true;');
  await f.run('uiAction(saveManualTransaction)')({currentTarget:form,preventDefault(){}});
  assert.equal(f.run('transactionModalOpen'),true);
  assert.equal(form.fields.quantity,'10');assert.equal(submit.disabled,false);
  assert.match(f.nodes.get('#operationError').textContent,/儲存空間不足/);
  assert.equal(f.nodes.get('#operationError').parentNode,dialog);
  assert.equal(f.run('transactions.length'),0);
});

test('an existing page error moves into the active dialog and its retry preserves input focus',async t=>{
  const f=createAppFixture(t);
  f.run("reportOperationError(Error('第一次失敗'))");
  const notice=f.nodes.get('#operationError'),main=f.nodes.get('#main-content');
  assert.equal(notice.parentNode,main);
  const dialog=f.element('transactionDialog'),input=f.element('transactionQuantity');
  f.nodes.set('[role="dialog"][aria-modal="true"]',dialog);
  input.focus();
  let retries=0,revealed=false;
  f.context.retryModalSave=async()=>{retries++;};
  notice.scrollIntoView=()=>{revealed=true;};
  f.run("reportOperationError(Error('第二次失敗'),'設定尚未儲存',retryModalSave)");
  assert.equal(notice.parentNode,dialog);
  assert.equal(main.children.includes(notice),false);
  assert.equal(notice.getAttribute('role'),'alert');
  assert.match(notice.textContent,/第二次失敗/);
  assert.equal(revealed,true);
  assert.equal(f.doc.activeElement,input);
  await notice.children[0].fire('click');
  assert.equal(retries,1);
  assert.equal(notice.children[0].disabled,false);
});

test('dividend cash flow includes a first holding in the current month and announced next-year receipts',t=>{
  const f=createAppFixture(t);
  f.run(`transactions=[{id:'t',date:'2026-09-01',symbol:'0050',quantity:100,price:10,fee:0,acquisitionType:'MANUAL_BUY'}];marketCaches=[{symbol:'0050',prices:[{date:'2026-09-02',close:10}],dividends:[{exDate:'2026-09-03',paymentDate:'2026-09-05',cash:2},{exDate:'2026-09-03',paymentDate:'2027-01-05',cash:1}]}];`);
  const html=f.run('dividendsPage()');
  assert.match(html,/<option value="2026"/);assert.match(html,/<option value="2027"/);
  assert.doesNotMatch(html,/undefined 年/);assert.match(html,/2026 年股息概況/);
});

test('retirement screens distinguish incomplete dividend history from a verified zero dividend',t=>{
  const f=createAppFixture(t);
  f.run(`transactions=[{id:'t',date:'2026-09-01',symbol:'0050',quantity:100,price:10,fee:0,acquisitionType:'MANUAL_BUY'}];marketTradingDates=['2026-09-04'];marketCaches=[{symbol:'0050',prices:[{date:'2026-09-04',close:10}],dividends:[]}];settings.retirementBirthMonth='1986-09';settings.retirementBirthMonthConfirmed=true;`);
  assert.match(f.run('retirementCalculatorPage()'),/資料不足不代表沒有配息/);
  assert.match(f.run('overviewRetirementSnapshot()'),/配息資料待補齊/);
  f.run("marketCaches=[{...marketCaches[0],dividendCoverageFrom:'2025-01-01',dividendCheckedThrough:'2026-09-04', splitCheckedThrough:'2026-09-04'}]");
  assert.equal(f.run('dividendForecast().coverageComplete'),true);
  assert.match(f.run('retirementCalculatorPage()'),/id="projectionDividendAmount">0 元/);
});

test('overview shows one retirement result and switches the two facts when the plan cannot fund retirement', t => {
  const {run} = createAppFixture(t);
  run(`
    settingsStore.replace({...createDefaultSettings(), retirementBirthMonth:'1986-09',
      retirementBirthMonthConfirmed:true, retirementMonthlyContribution:0, retirementWithdrawalRate:0});
    budgetPlans=[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}];
    budgetItems=[{id:'rent',planId:'default',name:'房租',bucket:'NEED',isActive:true,calculationMode:'RECURRING',
      occurrenceAmount:10000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-09'}];
    transactions=[{id:'buy',date:'2026-01-02',symbol:'0050',quantity:200000,price:70,fee:0,acquisitionType:'MANUAL_BUY'}];
    marketCaches=[{symbol:'0050',prices:[{date:'2026-09-04',close:75}],
      dividends:[{cash:3,exDate:'2026-02-03',paymentDate:'2026-02-10'}],
      dividendCoverageFrom:'2025-01-01',dividendCheckedThrough:'2026-09-07',splitCheckedThrough:'2026-09-07'}];
  `);
  const now = run('blueDashboardOverview(metrics())');
  assert.equal(now.match(/現在可退休/g)?.length, 1);
  assert.match(now, /退休時預估年股息<\/dt><dd>600,000 元/);
  assert.match(now, /100 歲預估剩餘/);
  assert.match(now, /提領率上限 0.0%/);
  run('marketCaches=[{...marketCaches[0], dividends:[]}]');
  const behind = run('overviewRetirementSnapshot()');
  assert.match(behind, /尚未達標/);
  assert.match(behind, /每月生活費目標<\/dt><dd>10,000 元/);
  assert.doesNotMatch(behind, /100 歲預估剩餘|預估可支應|overview-retirement-timeline/);
});

test('background market refresh preserves a transaction draft',t=>{
  const f=createAppFixture(t);
  f.run("let renders=0;render=()=>renders++;transactionModalOpen=true;refreshMarketView();");
  assert.equal(f.run('renders'),0);
});

test('retirement market refresh updates asset sources and results without replacing the draft', t => {
  const f = createAppFixture(t);
  const amount = f.element('projectionAssetAmount');
  const form = f.element('retirementProjectionForm');
  const result = f.element('retirementProjectionResult');
  const input = f.element('monthlyContribution');
  form.fields = {
    birthMonth: '1986-09', otherMonthlyIncome: '0', monthlyContribution: '12345',
    annualReturnRate: '12.5', inflationRate: '2', withdrawalRate: '0',
  };
  input.value = '12345';
  input.focus();
  f.run(`
    page = 'retirement-calculator';
    settingsStore.replace({ ...createDefaultSettings(), retirementBirthMonth:'1986-09', retirementBirthMonthConfirmed:true });
    transactions = [{ id:'t', date:'2026-09-01', symbol:'0050', quantity:100, price:100, fee:0, acquisitionType:'MANUAL_BUY' }];
    marketTradingDates = ['2026-09-04'];
    marketCaches = [{ symbol:'0050', prices:[], dividends:[], dividendCoverageFrom:'2025-01-01', dividendCheckedThrough:'2026-09-04', splitCheckedThrough:'2026-09-04' }];
    let refreshedProjection;
    bindProjectionChart = projection => { refreshedProjection = projection; };
    render = () => { throw Error('Market refresh must preserve the existing form'); };
    refreshMarketView();
  `);
  assert.equal(amount.textContent, '10,000 元', 'missing prices use the cost estimate');
  f.run(`
    marketCaches = [{ ...marketCaches[0], prices:[{ date:'2026-09-04', close:200 }] }];
    refreshMarketView();
  `);
  assert.equal(amount.textContent, '20,000 元');
  assert.equal(f.run('refreshedProjection.currentAssets'), 20000);
  assert.equal(f.run('refreshedProjection.monthlyContribution'), 12345);
  assert.equal(f.run('refreshedProjection.annualReturnRate'), 0.125);
  assert.equal(f.nodes.get('#retirementProjectionForm'), form);
  assert.equal(f.nodes.get('#retirementProjectionResult'), result);
  assert.equal(f.doc.activeElement, input);
  assert.equal(input.value, '12345');
});

test('a load holding an older settings snapshot cannot overwrite a newer successful settings save',async t=>{
  const f=createAppFixture(t);
  let releaseCollections,settingsWereRead;
  const blockedCollection=new Promise(resolve=>{releaseCollections=resolve;});
  const settingsRead=new Promise(resolve=>{settingsWereRead=resolve;});
  t.after(()=>releaseCollections());
  f.context.__blockedCollection=blockedCollection;
  f.context.__settingsWereRead=settingsWereRead;
  f.run('render=()=>{};scheduleMarketSyncCheck=()=>{};maybeAutoSyncMarket=async()=>{};');
  await f.run("saveSettingsPatch({trendTooltipEventLimit:3,showTotalReturn:true})");
  await f.run("budgetPlanRepository.save({id:'default',source:'ITEMIZED',selectedTarget:'NEEDS_AND_WANTS',bufferRateBps:0})");
  f.run(`
    const settingsRaceRead=getAllRecords;
    getAllRecords=async name=>{
      const rows=await settingsRaceRead(name);
      if(name==='settings')globalThis.__settingsWereRead(rows);
      if(name==='budgetItems')await globalThis.__blockedCollection;
      return rows;
    };
  `);
  const loading=f.run('load()');
  const oldSnapshot=await settingsRead;
  assert.equal(oldSnapshot[0].trendTooltipEventLimit,3);
  await f.run('saveSettingsPatch({trendTooltipEventLimit:9,showTotalReturn:false})');
  releaseCollections();
  await loading;
  assert.equal(f.run('settings.trendTooltipEventLimit'),9);
  assert.equal(f.run('settings.showTotalReturn'),false);
  const persisted=JSON.parse(f.storage.get('srd-file-fallback:settings'))[0];
  assert.equal(persisted.trendTooltipEventLimit,9);
  assert.equal(persisted.showTotalReturn,false);
});

test('replacement waits for an old load migration write before removing its budget data',async t=>{
  const f=createAppFixture(t),events=[];
  let releaseMigration,migrationStarted;
  const migrationGate=new Promise(resolve=>{releaseMigration=resolve;});
  const started=new Promise(resolve=>{migrationStarted=resolve;});
  t.after(()=>releaseMigration());
  f.context.__migrationGate=migrationGate;
  f.context.__migrationStarted=migrationStarted;
  f.context.__migrationEvents=events;
  f.run('render=()=>{};scheduleMarketSyncCheck=()=>{};maybeAutoSyncMarket=async()=>{};');
  await f.run(`replaceBrowserData({
    settings:[createDefaultSettings()],budgetPlans:[{id:'default',source:'ITEMIZED'}],
    budgetItems:[{id:'old-budget',bucket:'NEED',name:'房租',calculationMode:'RECURRING',occurrenceAmount:1000,frequency:'MONTHLY'}]
  })`);
  f.run(`
    const migrationRaceSave=saveRecords;
    saveRecords=async(name,rows)=>{
      const migrating=name==='budgetItems'&&rows.some(row=>row.id==='old-budget');
      if(migrating){globalThis.__migrationStarted();await globalThis.__migrationGate;}
      await migrationRaceSave(name,rows);
      if(migrating)globalThis.__migrationEvents.push('migration-write');
    };
  `);
  const oldLoad=f.run('load()');
  await started;
  let replacementFinished=false;
  const replacement=f.run(`replaceDataSafely(async()=>{
    await replaceBrowserData({settings:[createDefaultSettings()],budgetPlans:[{id:'default',source:'ITEMIZED'}],budgetItems:[]});
    globalThis.__migrationEvents.push('replacement');
    settingsStore.replace(createDefaultSettings());budgetItems=[];budgetPlans=[];
    await load();
  })`).then(()=>{replacementFinished=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(replacementFinished,false);
  assert.deepEqual(events,[]);
  assert.equal(f.run('dataMaintenance'),true);
  releaseMigration();
  await Promise.all([oldLoad,replacement]);
  assert.deepEqual(events,['migration-write','replacement']);
  assert.equal((await f.run('budgetItemRepository.list()')).length,0);
  assert.equal(f.run('budgetItems.length'),0);
  assert.equal(f.run('dataMaintenance'),false);
});

test('overview birth month keeps the last edit while a previous save is pending', async t => {
  const f = createAppFixture(t);
  const form = f.element('overviewBirthMonthForm');
  const input = f.element();
  form.elements = {birthMonth:input};
  f.run(`globalThis.writes=[];globalThis.renders=0;
    const testStore = createSettingsStore({repository:{save:async value => {
      writes.push(value.retirementBirthMonth);
      if (writes.length === 1) await new Promise(resolve => { globalThis.release = resolve; });
    }}});
    saveSettingsPatch = patch => testStore.save(patch);
    render = () => { renders++; };
    bindOverviewBirthMonth();`);
  input.value = '1986-01';
  form.fire('input');
  await new Promise(resolve => setImmediate(resolve));
  input.value = '1986-02';
  form.fire('input');
  form.fire('submit');
  f.run('release()');
  await f.run('testStore.whenIdle()');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(f.run('writes')), ['1986-01','1986-02']);
  assert.equal(f.run('testStore.getSnapshot().retirementBirthMonth'), '1986-02');
  assert.equal(f.run('renders'), 1);
});

test('dividend cards use Taipei months and years when the device is still on the previous day', t => {
  for (const [instant, paidDate, months, amount] of [
    ['2026-03-31T16:30:00Z','2026-03-01',4,'300'],
    ['2026-12-31T16:30:00Z','2027-01-01',1,'1,200'],
  ]) {
    const f = createAppFixture(t, {now:instant});
    f.context.paidDate = paidDate;
    const html = f.run(`
      Date.prototype.getMonth = Date.prototype.getUTCMonth;
      Date.prototype.getFullYear = Date.prototype.getUTCFullYear;
      const paidMonth = paidDate.slice(0,7);
      dividendSummary = () => ({
        rows:[{symbol:'0050', basis:paidDate, amount:1200}],
        monthly:{[paidMonth]:1200}, paidMonthly:{[paidMonth]:1200}
      });
      dividendsPage()`);
    assert.ok(html.includes('今年 1 月至 '+months+' 月已發放股息的平均'));
    assert.ok(html.includes('平均月股息</p><strong>'+amount+' 元'));
  }
});

test('overview distinguishes missing holdings, pending data, zero income and an exceeded target', t => {
  const {run, nodes, element} = createAppFixture(t);
  const overview = () => run('blueDashboardOverview(metrics())');
  assert.match(overview(), /新手設定進度/);
  assert.doesNotMatch(overview(), /blue-goal-value/);
  assert.match(overview(), /準備出發，尚無覆蓋率/);
  run(`budgetPlans=[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}];
    budgetItems=[{id:'rent',planId:'default',name:'房租',bucket:'NEED',isActive:true,calculationMode:'RECURRING',
      occurrenceAmount:10000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-09'}]`);
  assert.match(overview(), /待加入持股/);
  run(`transactions=[{id:'buy',date:'2026-01-02',symbol:'0050',quantity:10000,price:70,fee:0,acquisitionType:'MANUAL_BUY'}]`);
  assert.match(overview(), /待補齊配息資料/);
  assert.match(overview(), /準備出發，尚無覆蓋率/);
  assert.match(overview(), /overviewBirthMonthForm/);
  run(`marketCaches=[{symbol:'0050',prices:[{date:'2026-02-02',close:72}],dividends:[],
    dividendCoverageFrom:'2025-01-01',dividendCheckedThrough:'2026-09-07',splitCheckedThrough:'2026-09-07'}]`);
  assert.match(overview(), /class="blue-goal-value">0%/);
  assert.match(overview(), /data-stage="0"/);
  assert.doesNotMatch(overview(), /尚無覆蓋率/);
  run(`marketCaches=[{...marketCaches[0], dividends:[{cash:13.5,exDate:'2026-02-03',paymentDate:'2026-02-10'}]}]`);
  assert.match(overview(), /class="blue-goal-value">150%/);
  assert.match(overview(), /aria-valuenow="100.0"/);
  assert.match(overview(), /每月多出 <b>5,000 元/);
  assert.match(overview(), /data-stage="5"/);
  const nearGoal = run('overviewCoverage({avg:9999, elapsedMonths:9}, false)');
  assert.match(nearGoal, /data-stage="4"/);
  assert.match(nearGoal, /&lt;100%/);
  assert.doesNotMatch(nearGoal, /已達標/);
  const exactGoal = run('overviewCoverage({avg:10000, elapsedMonths:9}, false)');
  assert.match(exactGoal, /data-stage="5"/);
  assert.match(exactGoal, /剛好覆蓋每月生活費/);

  const summary = Object.assign(element(), {contains:() => false});
  nodes.set('.overview-summary', summary);
  element('overviewBirthMonthForm');
  const input = element('overviewBirthMonth');
  input.value = '1986-02';
  input.focus();
  run(`page='overview';
    marketCaches=[{...marketCaches[0], dividends:[{cash:4.5,exDate:'2026-02-03',paymentDate:'2026-02-10'}]}];
    refreshMarketView();`);
  assert.match(summary.innerHTML, /class="blue-goal-value">50%/);
  assert.match(summary.innerHTML, /data-stage="3"/);
  assert.equal(run('document.activeElement'), input);
  assert.equal(input.value, '1986-02');
});

test('holdings summary distinguishes absent quotes, partial valuation and free shares', t => {
  const f = createAppFixture(t);
  f.run(`transactions = [
    {id:'a',symbol:'0050',date:'2024-01-02',quantity:100,price:60,fee:10,acquisitionType:'MANUAL_BUY'},
    {id:'b',symbol:'0056',date:'2024-02-02',quantity:50,price:40,fee:5,acquisitionType:'MANUAL_BUY'}
  ];`);
  const summary = () => f.run('holdingsSummary()');
  assert.match(summary(), /待同步收盤價/);
  assert.match(summary(), /8,015 元/);
  assert.doesNotMatch(summary(), /0\.00%/);

  f.run("marketCaches = [{symbol:'0050',prices:[{date:'2024-04-03',close:70}],splits:[],dividends:[]}];");
  const partial = summary();
  assert.match(partial.replace(/<[^>]+>/g, ''), /9,005 元/);
  assert.match(partial, /依估算市值占比/);
  assert.match(partial, /估 22.3%/);
  assert.match(partial, /1 檔缺少報價/);
  assert.match(partial, /報價齊全後顯示/);
  assert.doesNotMatch(partial, /\+990 元/);

  f.run("transactions = [{...transactions[0],price:null,fee:0,acquisitionType:'STOCK_DIVIDEND'}];");
  const free = summary();
  assert.match(free, /\+7,000 元/);
  assert.match(free, /成本為零/);
  assert.doesNotMatch(free, /NaN|Infinity/);
});
