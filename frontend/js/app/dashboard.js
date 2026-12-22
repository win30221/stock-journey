import { holdingAllocation, allocationPanel, bindHoldingAllocation } from '../components/holding-allocation.js';
import { coverageLandscape } from '../components/coverage-landscape.js';
import { createMarketBrowser } from './market-browser.js';
import { projectionChart, bindProjectionChart, addProjectionMethodInfo } from '../components/projection-chart.js';
import { addNumberSteppers } from '../components/number-stepper.js';
import { budgetHighlights, budgetIcon, dividendCoverage } from '../components/budget-summary.js';
import { renderBudgetEditor, BUDGET_CATEGORIES, BUDGET_FREQUENCIES } from '../components/budget-editor.js';
import { normaliseMarketDividends, readMarketCache, DIVIDEND_CACHE_VERSION } from '../domain/dividends.js';
import { normaliseSplitEvents, splitAdjustedQuantity, splitCoverageComplete } from '../domain/splits.js';
import { createComparisonPage } from './comparison-page.js';
import { ACQUISITIONS, BACKUP_SCHEMA_VERSION, MARKET_DATA_READY_MINUTES, MARKET_RETRY_BASE_MINUTES, TREND_EVENT_MARKER_SETTINGS } from '../lib/constants.js';
import { escapeHtml, fmt, fmtAverageCost, fmtPerShare, fmtSignedMoney, fmtShares, money } from '../lib/format.js';
import { isWaitingForTodayClose, isWeekday, marketTargetDate as resolveMarketTargetDate, shiftDate, taipeiClock, today, uid } from '../lib/date.js';
import { calculateTransactionCost, calculateUnrealizedReturn } from '../domain/portfolio.js';
import { ageAtYearMonth, calculateAnnualBudget, calculateBudgetSummaryAt, calculateRetirementProjection, inferBirthMonth, isYearMonth } from '../domain/retirement.js';
import { projectionControl, bindProjectionControls } from '../components/projection-controls.js';
import { readProjectionInputs, validateProjectionValues, withScenarioExpense } from '../domain/projection-input.js';
import { calculatePortfolioSnapshot } from './portfolio-model.js';
import { checkedThrough, createMarketSyncPlan, dateMin, dividendKey, firstMarketDate, lastMarketDate, mergeRows } from '../domain/market.js';
import { createBackup, backupTransaction } from './backup-export.js';
import { readBackupPayload } from '../domain/backup.js';
import { orderedBudgetItems, normaliseBudgetItems, budgetItemBaseMonthForSave } from '../domain/budget-items.js';
import { createCsvImporter } from './import-transactions.js';
import { createStockSearch } from './stock-search.js';
import { waitForPersonalWrites, addTransactionImport, patchBudgetPlan, budgetItemRepository, budgetPlanRepository, marketCacheRepository, replaceBrowserData, settingsRepository, transactionRepository, useCloudDataStore, readPersonalBackup, readLocalPersonalData } from '../repositories/browser.js';
import { createCloudDataStore } from '../repositories/cloud.js';
import { isCloudMode, cloudRequest, readCloudSession, loadGoogleSignIn } from './cloud-session.js';
import { fetchFinMindData } from '../services/finmind.js';
import { confirmDestructive } from '../components/confirmation.js';
import { createAssetTrendChart } from '../components/asset-trend-chart.js';
import { createFormDrafts } from '../components/form-drafts.js';
import { bindDialogFocus, clearDialogFocus } from '../components/dialog.js';
import { bindAccountMenu } from '../components/account-menu.js';
import { toast } from '../components/toast.js';
import { hashForPage, pageFromHash } from './router.js';
import { memoizeLatest } from '../domain/trend.js';
import { createDataWriteQueue, createCancellableTask, createAutosave } from './async-state.js';
import { createDefaultSettings, createSettingsStore, normaliseSettings, normaliseProjectionSetting, normaliseGainMilestoneInterval, normaliseTrendTooltipEventLimit } from './settings.js';
import { validateTransactionFields } from '../domain/transaction-validation.js';

let transactions = [], marketCaches = [], budgetPlans = [], budgetItems = [], syncProgress = '', settings = createDefaultSettings(), page = pageFromHash(globalThis.location?.hash), transactionModalOpen = false, dividendYear = null, autoSyncInProgress = false, marketSyncInProgress = false, marketSyncTimer = null, marketTradingDates = [], marketCalendarLoaded = false, marketCalendarRetryAfter = null;
let trendState = { frequency: 'month', range: 'all', start: null, end: null };
const overviewTrend = createAssetTrendChart({
  getTransactions:() => transactions, getMarketCaches:() => marketCaches,
  getSettings:() => settings, getDate:today, getState:() => trendState,
  getMount:() => document.querySelector('#trendChartMount'),
});
let holdingTrend = null, refreshHoldingTrend = null, holdingsNeedRefresh = false;
let holdingsAscending = false;
let dividendFilters = {};
let budgetAnnualView = false, budgetListFilter = '';
const collapsedBudgetGroups = new Map();
let budgetEditId = null, budgetEditorOpen = false, budgetInflationSaving = false, budgetDraft = null, budgetReorderMode = false, budgetUndoItem = null, budgetUndoTimer = null, transactionEditId = null, transactionUndoRows = [], transactionUndoTimer = null, aiImportGuideOpen = false;
let onboardingCompletionNoticeVisible = false;
const stockSearch = createStockSearch({ getMarketCaches:() => marketCaches, isTransactionModalOpen:() => transactionModalOpen });
const marketBrowser = createMarketBrowser({
  marketSyncSummary, marketCacheDisplayRows, isMarketAutoSyncPaused, cacheFor, splitEventDetails,
  getProgress: () => syncProgress, isSyncing: () => marketSyncInProgress, repaint: render,
});
const formDrafts = createFormDrafts();
const root = document.querySelector('#root');
const marketTask = createCancellableTask();
const comparisonPage = createComparisonPage({
  stockSearch, fetchData:fetchFinMindData,
  getCaches:() => marketCaches, getTargetDate:() => marketTargetDate(),
  isActive:() => page === 'stock-comparison',
  repaint:() => { if (page === 'stock-comparison' && !dataMaintenance) render(); },
});
let dataMaintenance = false, dataRevision = 0;
let loadQueue = Promise.resolve();
const personalCommands = createDataWriteQueue();
const importTransactions = createCsvImporter({
  queue:personalCommands, list:transactionRepository.list, commit:addTransactionImport, createId:uid,
  confirmPlan(plan) {
    const warnings = [...plan.errors];
    if (plan.duplicateRows.length) warnings.push(`第 ${plan.duplicateRows.join('、')} 列與既有或同檔交易完全相同`);
    const details = warnings.slice(0, 5);
    if (warnings.length > details.length) details.push(`另有 ${warnings.length - details.length} 則提示`);
    return confirmDestructive({
      title:'確認匯入 CSV？', description:`將新增 ${plan.records.length} 筆交易，請先核對下列資料。`,
      details, confirmLabel:'匯入有效交易', cancelLabel:'取消匯入',
    });
  },
});
let cloudUser = null;
let deviceSyncState = {};

function marketSyncState() {
  return cloudUser ? deviceSyncState : settings;
}
async function saveMarketSyncState(patch) {
  if (!cloudUser) return saveSettingsPatch(patch);
  const state = { ...deviceSyncState, ...patch, id:`sync-status:${cloudUser.id}` };
  await marketCacheRepository.save(state);
  deviceSyncState = state;
}
let accountStore = null;
let accountMenuCleanup = null;
let logoutInProgress = false;
let logoutWriteError = null;
let projectionInvalid = false;
const projectionControls = new WeakMap();
let accountSaveState = { state:'ready', error:null };
const settingsStore = createSettingsStore({ repository:settingsRepository, initialSettings:settings });
// The legacy renderer reads this reference; all changes are published by the store.
settings = settingsStore.getSnapshot();
settingsStore.subscribe(snapshot => { settings = snapshot; });

async function saveSettingsPatch(patch) {
  await settingsStore.save(patch);
  document.querySelector('#operationError')?.remove();
}
function reportOperationError(error, label = '無法儲存變更', retry, retryLabel = '重試儲存') {
  console.error(label, error);
  const message=`${label}：${error.message || '本機儲存暫時無法使用'}。請保留目前輸入並重試。`;
  const dialog=document.querySelector('[role="dialog"][aria-modal="true"]');
  const container=dialog || document.querySelector('#main-content') || root;
  let notice=document.querySelector('#operationError');
  if(!notice){
    notice=document.createElement('p');notice.id='operationError';notice.className='operation-error';
    notice.setAttribute('role','alert');
  }
  // A modal makes the page inert; keep failures and their retry inside it.
  if(notice.parentNode!==container)container.prepend(notice);
  delete notice.dataset.operation;
  notice.textContent=message;
  if (cloudUser && [401, 409].includes(error.status)) {
    updateAccountSaveState({ state:'error', error });
    const conflict = error.status === 409;
    notice.textContent = conflict ? '另一個分頁已更新帳號資料。目前輸入仍保留。請另開最新資料，比對後在新分頁重新套用修改。' : '登入已過期。請另開分頁重新登入，再回到此頁重試；目前輸入會保留。';
    const signIn = document.createElement('a');
    signIn.href = conflict ? location.href : './';
    signIn.target = '_blank';
    signIn.rel = 'noopener';
    signIn.className = 'secondary';
    signIn.textContent = conflict ? '查看最新資料（另開分頁）' : '重新登入（另開分頁）';
    notice.append(signIn);
  }
  if(retry && error.status !== 409){
    const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=retryLabel;
    button.addEventListener('click',async()=>{button.disabled=true;try{await retry();}finally{if(button.isConnected)button.disabled=false;}});
    notice.append(button);
  }
  // Announce the alert and reveal it without moving focus away from current input.
  if(dialog)notice.scrollIntoView?.({block:'nearest'});
  return notice;
}
function uiAction(action, label, retryLabel) {
  return async (...args) => {
    if(dataMaintenance){args[0]?.preventDefault?.();return;}
    const control=args[0]?.currentTarget;
    const eventType=args[0]?.type;
    const revision=dataRevision;
    const button=control?.tagName==='BUTTON'?control:control?.querySelector?.('button[type="submit"]');
    if(button?.disabled)return;
    if(button)button.disabled=true;
    try { return await action(...args); }
    catch(error) {
      const retry = control && (() => {
        if (!control.isConnected || revision !== dataRevision || dataMaintenance) return;
        if (eventType === 'submit') control.requestSubmit();
        else if (eventType === 'change') control.dispatchEvent(new Event('change', { bubbles:true }));
        else control.click();
      });
      const notice = reportOperationError(error, label, retry, retryLabel);
      if (control?.id && notice) notice.dataset.operation = control.id;
    }
    finally { if(button?.isConnected)button.disabled=false; }
  };
}
const chartSettingsAutosave=createAutosave(saveSettingsPatch,{onError:(error,retry)=>reportOperationError(error,'設定尚未儲存',retry)});
const projectionAutosave=createAutosave(saveSettingsPatch,{onError:(error,retry)=>reportOperationError(error,'試算條件尚未儲存',retry)});

async function replaceDataSafely(action, { discardSettings = true } = {}) {
  if(dataMaintenance)return;
  dataMaintenance=true;
  dataRevision++;
  personalCommands.invalidate();
  const shell=document.querySelector('.shell'),previousInert=shell?.inert;
  if(shell)shell.inert=true;
  clearTimeout(marketSyncTimer);
  try {
    await marketTask.cancel();
    await comparisonPage.reset();
    // Data migrations can write during loading, so finish them before replacement.
    await personalCommands.whenIdle();
    await waitForPersonalWrites();
    await loadQueue;
    if(discardSettings)await Promise.all([chartSettingsAutosave.cancel(),projectionAutosave.cancel()]);
    else {const saved=await Promise.all([chartSettingsAutosave.flush(),projectionAutosave.flush()]);if(saved.includes(false))throw Error('設定尚未儲存，請重試後再清除快取');}
    await settingsStore.whenIdle();
    await action();
  } finally {
    dataMaintenance=false;
    if(shell?.isConnected)shell.inert=Boolean(previousInert);
    scheduleMarketSyncCheck();
  }
}
let mobileNavigationCleanup = null;

// The Taipei trading cutoff is minute-aligned. A refreshed calendar replaces the array.
const targetForMinute = memoizeLatest((minute, dates) =>
  resolveMarketTargetDate(new Date(minute * 60000), dates));
function marketTargetDate(now = new Date(), tradingDates = marketTradingDates) {
  return targetForMinute(Math.floor(now.getTime() / 60000), tradingDates);
}
function canonicaliseRoute() {
  page = pageFromHash(globalThis.location?.hash);
  const expectedHash = hashForPage(page);
  if (globalThis.location?.hash === expectedHash) return;
  try {
    if (globalThis.history?.replaceState) globalThis.history.replaceState(null, '', expectedHash);
    else if (globalThis.location) globalThis.location.hash = expectedHash;
  } catch { globalThis.location.hash = expectedHash; }
}
function renderPageAtTop() {
  globalThis.scrollTo?.(0, 0);
  render();
  document.querySelector('#main-content')?.focus({ preventScroll:true });
}
function resetPageEditors() {
  dividendFilters = {};
  settingsTab = 'general';
  onboardingCompletionNoticeVisible=false;
  transactionEditId=null;
  transactionModalOpen=false;
  aiImportGuideOpen=false;
  budgetReorderMode=false;
  holdingsAscending=false;
  budgetAnnualView=false;
  budgetListFilter='';
  collapsedBudgetGroups.clear();
  if (!formDrafts.has('budgetItemForm')) {
    budgetEditorOpen = false;
    budgetEditId = null;
    budgetDraft = null;
  }
}
function navigateToPage(nextPage) {
  if (nextPage === page) return;
  resetPageEditors();
  const nextHash = hashForPage(nextPage);
  page = pageFromHash(nextHash);
  if (globalThis.location?.hash !== nextHash) globalThis.location.hash = nextHash;
  renderPageAtTop();
}
function syncPageFromHash() {
  const nextPage = pageFromHash(globalThis.location?.hash);
  const canonicalHash = hashForPage(nextPage);
  if (globalThis.location?.hash !== canonicalHash) {
    try {
      if (globalThis.history?.replaceState) globalThis.history.replaceState(null, '', canonicalHash);
      else if (globalThis.location) globalThis.location.hash = canonicalHash;
    } catch { globalThis.location.hash = canonicalHash; }
  }
  if (page === nextPage) return;
  resetPageEditors();
  page = nextPage;
  renderPageAtTop();
}
const PAGE_LABELS = {
  overview: '投資總覽',
  budget: '退休生活預算',
  transactions: '持股與交易',
  'retirement-calculator': '退休試算',
  dividends: '股息現金流',
  'market-data': '市場資料',
  'stock-comparison': '股票比較',
  settings: '設定',
};
async function load(options = {}) {
  if (isCloudMode() && !cloudUser) return startCloudSession();
  const revision=dataRevision;
  const pending=loadQueue.then(()=>revision===dataRevision?hydrateBrowserData(options,revision):false);
  loadQueue=pending.catch(()=>false);
  return pending;
}
async function hydrateBrowserData({ announceOnboardingCompletion = false } = {}, loadDataRevision=dataRevision) {
  try {
    await settingsStore.whenIdle();
    const readSettingsRevision=settingsStore.getRevision();
    const wasOnboardingComplete = getOnboardingState().isComplete;
    const [savedTransactions, savedMarketCaches, savedSettings, savedBudgetPlans, savedBudgetItems] = await Promise.all([
      transactionRepository.list(), marketCacheRepository.list(), settingsRepository.first(), budgetPlanRepository.list(), budgetItemRepository.list(),
    ]);
    if(loadDataRevision!==dataRevision)return false;
    transactions = savedTransactions;
    deviceSyncState = cloudUser ? savedMarketCaches.find(row => row.id === `sync-status:${cloudUser.id}`) || {} : {};
    marketCaches = savedMarketCaches.filter(row => row.symbol).map(readMarketCache);
    stockSearch.refreshKnownCatalog();
    budgetPlans = savedBudgetPlans;
    budgetItems = savedBudgetItems;
    if (savedSettings && readSettingsRevision===settingsStore.getRevision()) {
      settingsStore.replace(normaliseSettings(savedSettings, { asOfMonth:currentYearMonth() }));
    }
    const starterItems = budgetItems.filter(item => item.isStarter === true);
    if (starterItems.length) { await budgetItemRepository.removeMany(starterItems.map(item=>item.id)); budgetItems=budgetItems.filter(item=>item.isStarter!==true); }
    const normalisedItems = normaliseBudgetItems(budgetItems, currentYearMonth());
    const currentById = new Map(budgetItems.map(item => [item.id, item]));
    const changedItems = normalisedItems.filter(item => Number(currentById.get(item.id)?.sortOrder) !== item.sortOrder || currentById.get(item.id)?.amountBaseMonth !== item.amountBaseMonth);
    if (changedItems.length) await budgetItemRepository.saveMany(changedItems);
    budgetItems = normalisedItems;
    const plan = budgetPlans[0];
    if (!plan) await seedBudgetPlan();
    else if (plan.source === 'LEGACY_MONTHLY_TARGET') { const migrated={...plan,source:'ITEMIZED',updatedAt:new Date().toISOString()}; await budgetPlanRepository.save(migrated); budgetPlans=[migrated]; }
    const onboardingCompletedNow = announceOnboardingCompletion && !wasOnboardingComplete && getOnboardingState().isComplete;
    if (onboardingCompletedNow) onboardingCompletionNoticeVisible = true;
    else if (!getOnboardingState().isComplete) onboardingCompletionNoticeVisible = false;
    canonicaliseRoute(); render(); scheduleMarketSyncCheck(); void maybeAutoSyncMarket();
    return onboardingCompletedNow;
  } catch (error) {
    root.innerHTML = `<section class="load-error"><h1>無法載入儀表板</h1><p>${escapeHtml(error.message || '瀏覽器阻擋了本機儲存功能。')}</p><button onclick="location.reload()">重新載入</button></section>`;
    return false;
  }
}
function cost(transaction) { return calculateTransactionCost(transaction); }
const readPortfolioSnapshot = memoizeLatest((transactions, marketCaches, dividendDateBasis, asOfDate, requiredThroughDate) =>
  calculatePortfolioSnapshot({ transactions, marketCaches, dividendDateBasis, asOfDate, requiredThroughDate }));
function portfolioSnapshot() {
  return readPortfolioSnapshot(transactions, marketCaches, settings.dividendDateBasis, today(), marketTargetDate());
}
function grouped() { return portfolioSnapshot().holdings; }
const indexMarketCaches = memoizeLatest(caches => new Map(caches.map(cache => [cache.symbol, cache])));
function cacheFor(symbol) {
  return indexMarketCaches(marketCaches).get(symbol);
}

const transactionsBySymbol = memoizeLatest(records => {
  const groups = new Map();
  for (const row of records) {
    let group = groups.get(row.symbol);
    if (!group) {
      group = { rows:[], firstDate:row.date };
      groups.set(row.symbol, group);
    }
    group.rows.push(row);
    if (row.date < group.firstDate) group.firstDate = row.date;
  }
  return groups;
});
function marketCacheDisplayRows(summary = marketSyncSummary()) {
  const heldSymbols=new Set(summary.symbols);
  return [...marketCaches].map(cache=>{
    const cachedOnly=!heldSymbols.has(cache.symbol), suffix=cachedOnly?'（無持股・快取保留）':'';
    return {...cache,cachedOnly,name:cache.name?`${cache.name}${suffix}`:cachedOnly?'無持股・快取保留':null};
  }).sort((a,b)=>a.symbol.localeCompare(b.symbol));
}
function lastPrice(symbol) {
  const prices = portfolioSnapshot().pricesBySymbol;
  return Object.hasOwn(prices, symbol) ? prices[symbol] : null;
}
function latestMarketDate() { return portfolioSnapshot().latestMarketDate; }
function earliestTransactionDate(symbol) {
  return transactionsBySymbol(transactions).get(symbol)?.firstDate ?? null;
}
function retryAvailable(cache, now = new Date()) { return !cache?.retryAfter || new Date(cache.retryAfter)<=now; }
function isMarketAutoSyncPaused(now = new Date()) { return Boolean(marketSyncState().marketAutoSyncPausedUntil)&&new Date(marketSyncState().marketAutoSyncPausedUntil)>now; }
function symbolNeedsMarketSync(symbol, target = marketTargetDate(), now = new Date()) {
  const cache=cacheFor(symbol), earliest=earliestTransactionDate(symbol), priceFrom=cache?.priceCoverageFrom||firstMarketDate(cache);
  if (!splitCoverageComplete(cache, target)) return retryAvailable(cache,now);
  if (!cache || !(cache.prices || []).length || !checkedThrough(cache,'price') || !checkedThrough(cache,'dividend')) return retryAvailable(cache,now);
  const plan = createMarketSyncPlan({cache,transactionStart:earliest,target});
  if (plan.priceNeeded || plan.dividendNeeded || (earliest&&priceFrom&&earliest<priceFrom)) return retryAvailable(cache,now);
  return Boolean(cache.syncErrors?.length) && retryAvailable(cache,now);
}
function marketSyncSummary(now = new Date()) {
  const symbols=[...transactionsBySymbol(transactions).keys()], target=marketTargetDate(now), waiting=isWaitingForTodayClose(now);
  const rows = symbols.map(symbol => {
    const cache = cacheFor(symbol);
    const last = lastMarketDate(cache);
    const priceReady = Boolean(last && last >= target && (cache.priceCheckedThrough || last) >= target);
    const dividendReady = Boolean(cache?.dividendCheckedThrough >= target && splitCoverageComplete(cache, target));
    return { symbol, cache, hasPrice:Boolean(last), priceReady, dividendReady, errors:cache?.syncErrors || [] };
  });
  const priceCount=rows.filter(row=>row.hasPrice).length, readyCount=rows.filter(row=>row.priceReady&&row.dividendReady&&!row.errors.length).length, errorCount=rows.filter(row=>row.errors.length).length;
  const state=marketSyncInProgress?'SYNCING':!symbols.length?'EMPTY':errorCount?'PARTIAL':readyCount===symbols.length?(waiting?'WAITING_FOR_CLOSE':'READY'):priceCount?'STALE':'PENDING';
  return {symbols,rows,target,waiting,priceCount,readyCount,errorCount,state,latestDate:latestMarketDate()};
}
function marketHeaderLabel(summary = marketSyncSummary()) {
  if (!summary.symbols.length) return '尚未匯入持股';
  if (summary.state==='SYNCING') return syncProgress||'市場資料更新中';
  if (isMarketAutoSyncPaused()&&!summary.latestDate) return '市場快取已清除 · 等待下次排程或手動同步';
  if (!summary.latestDate) return summary.errorCount?'市場資料同步失敗，可手動重試':'市場資料準備同步';
  const date=summary.latestDate.replaceAll('-','/');
  if (summary.state==='WAITING_FOR_CLOSE') return `截至 ${date} 收盤 · 今日資料約 17:30 更新`;
  if (['PARTIAL','STALE','PENDING'].includes(summary.state)) return `截至 ${date} 收盤 · 部分資料待更新`;
  return `截至 ${date} 收盤`;
}
function dividendSummary() { return portfolioSnapshot().dividendSummary; }
function dividendForecast() { return portfolioSnapshot().dividendForecast; }
function isUpcomingDividend(row) { return (row.paymentDate || row.basis) > today(); }
function metrics() { return portfolioSnapshot().metrics; }
async function ensureMarketCalendar(signal) {
  if (marketCalendarLoaded) return marketTradingDates;
  if (marketCalendarRetryAfter&&new Date(marketCalendarRetryAfter)>new Date()) return marketTradingDates;
  try {
    const dates=(await fetchFinMindData('TaiwanStockTradingDate',null,null,undefined,{signal})).map(row=>row.date).filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(date));
    if (!dates.length) throw Error('交易日曆沒有資料');
    marketTradingDates=dates;marketCalendarLoaded=true;marketCalendarRetryAfter=null;
  } catch (error) { if(error.name==='AbortError')throw error;marketCalendarRetryAfter=new Date(Date.now()+MARKET_RETRY_BASE_MINUTES*60000).toISOString();console.warn('Trading calendar sync failed; using weekday fallback:',error.message); }
  return marketTradingDates;
}
function marketSyncPlan(symbol, target, force = false) {
  return createMarketSyncPlan({ cache:cacheFor(symbol)||{}, transactionStart:earliestTransactionDate(symbol), target, force });
}
function nextMarketBoundary(now = new Date()) {
  const clock=taipeiClock(now);
  const boundaryHour = Math.floor(MARKET_DATA_READY_MINUTES / 60) - 8;
  const boundaryMinute = MARKET_DATA_READY_MINUTES % 60;
  const todayBoundary = new Date(Date.UTC(clock.year,clock.month-1,clock.day,boundaryHour,boundaryMinute));
  if (isWeekday(clock.date)&&todayBoundary>now) return todayBoundary;
  let next=shiftDate(clock.date,1);while(!isWeekday(next))next=shiftDate(next,1);
  const [year,month,day]=next.split('-').map(Number);return new Date(Date.UTC(year,month-1,day,boundaryHour,boundaryMinute));
}
function missingPriceRetryAfter(target, retryCount, now = new Date()) {
  const clock = taipeiClock(now);
  const delayMinutes = Math.min(60, MARKET_RETRY_BASE_MINUTES * 2 ** Math.max(0, retryCount - 1));
  const retry = new Date(now.getTime() + delayMinutes * 60000);
  // A suspended stock may never have a quote for this date. Stop intraday
  // polling at midnight; the next daily boundary will check again.
  if (target !== clock.date || taipeiClock(retry).date !== clock.date) {
    return nextMarketBoundary(now).toISOString();
  }
  return retry.toISOString();
}
function scheduleMarketSyncCheck() {
  if (isCloudMode() && !cloudUser) return;
  clearTimeout(marketSyncTimer);
  const now=new Date(), retryDates=[marketCalendarRetryAfter,...marketCaches.map(cache=>cache.retryAfter)].map(value=>value&&new Date(value)).filter(date=>date&&date>now), candidates=[nextMarketBoundary(now),...retryDates].sort((a,b)=>a-b), delay=Math.max(15000,candidates[0]-now);
  marketSyncTimer=setTimeout(async()=>{await maybeAutoSyncMarket();scheduleMarketSyncCheck();},Math.min(delay,2147483647));
}
async function maybeAutoSyncMarket() {
  if (isCloudMode() && !cloudUser) return;
  if (!transactions.length || dataMaintenance || isMarketAutoSyncPaused() || marketTask.busy || autoSyncInProgress) return;
  autoSyncInProgress = true;
  try { await syncMarket({ automatic:true }); }
  finally { autoSyncInProgress = false; }
}
function refreshMarketView() {
  if (holdingTrend) {
    holdingsNeedRefresh = true;
    refreshHoldingTrend();
    return;
  }
  if (page === 'stock-comparison') return;
  if(page==='retirement-calculator'){
    const assetAmount = document.querySelector('#projectionAssetAmount');
    if (assetAmount) assetAmount.textContent = fmt(metrics().market);
    const forecast=dividendForecast(),amount=document.querySelector('#projectionDividendAmount'),hint=document.querySelector('#projectionDividendHint');
    if(amount)amount.textContent=forecast.coverageComplete?fmt(forecast.annual):'資料待補齊';
    if (hint) hint.textContent = projectionDividendHint(forecast);
    const form=document.querySelector('#retirementProjectionForm'),result=document.querySelector('#retirementProjectionResult');
    if (form && result) {
      const values = projectionValuesFromForm(form);
      const controls = projectionControls.get(form);
      if (!projectionError(values, controls)) refreshProjection(result, values, controls);
    }
    return;
  }
  if (page === 'budget' && (budgetEditorOpen || document.querySelector('#budgetGoalSettings')?.contains(document.activeElement))) {
    refreshBudgetSummary(budgetSummary());
    return;
  }
  // Background updates must not replace an editor or a form being filled in.
  const birthForm = document.querySelector('#overviewBirthMonthForm');
  if (transactionModalOpen || aiImportGuideOpen || budgetEditorOpen || page==='settings' || birthForm) {
    if (page === 'overview') {
      // Refresh dividend coverage without replacing the birth month draft.
      const summary = birthForm && document.querySelector('.overview-summary');
      if (summary) {
        const focusedPage = summary.contains(document.activeElement) && document.activeElement.dataset.page;
        summary.innerHTML = overviewSummary(metrics());
        for (const button of summary.querySelectorAll('[data-page]')) {
          button.onclick = () => navigateToPage(button.dataset.page);
          if (button.dataset.page === focusedPage) button.focus({ preventScroll: true });
        }
      }
      repaintTrend();
    }
    const status=document.querySelector('.market-as-of');
    if (status) status.textContent=`市場資料：${marketHeaderLabel()}`;
    return;
  }
  render();
}
function refreshSyncProgress() {
  const status = document.querySelector('.market-as-of');
  if (status) status.textContent = '市場資料：' + syncProgress;
  const empty = document.querySelector('.market-empty-panel .market-empty');
  if (empty) empty.textContent = syncProgress;
  const button = document.querySelector('#marketSync');
  if (button) {
    button.setAttribute('aria-label', syncProgress);
    button.querySelector('span').textContent = syncProgress;
  }
}

async function syncMarket(options = {}) {
  if (isCloudMode() && !cloudUser) return;
  if (dataMaintenance || marketTask.busy) return;
  const automatic=Boolean(options.automatic);
  const revision=dataRevision;
  let failure;
  if (!transactions.length) { if(!automatic)toast('請先匯入交易紀錄');return; }
  try {
    await marketTask.run(async task => {
      task.check();
      marketSyncInProgress=true;
      await ensureMarketCalendar(task.signal);
      task.check();
      const target=marketTargetDate(),allSymbols=[...transactionsBySymbol(transactions).keys()];
      const symbols=automatic?allSymbols.filter(symbol=>symbolNeedsMarketSync(symbol,target)):allSymbols;
      if(!symbols.length)return;
      if(!automatic && marketSyncState().marketAutoSyncPausedUntil) await saveMarketSyncState({marketAutoSyncPausedUntil:null});
      task.check();
      const failures=[];
      syncProgress=`市場資料更新中：0 / ${symbols.length}`;
      refreshMarketView();
      let infoRows=[];
      if(symbols.some(symbol=>!cacheFor(symbol)?.name)) {
        try { infoRows=await fetchFinMindData('TaiwanStockInfo',null,null,undefined,{signal:task.signal});task.check();stockSearch.setCatalog(infoRows); }
        catch(error) { task.check();console.warn('Stock info sync failed:',error.message); }
      }
      const infoBySymbol=new Map(infoRows.map(row=>[String(row.stock_id),row]));
      let splitRows = null, splitFailure = null;
      try { splitRows = await fetchFinMindData('TaiwanStockSplitPrice', null, null, target, { signal:task.signal }); }
      catch (error) { task.check(); splitFailure = error.message; }
      task.check();
      async function prepareMarketCache(symbol) {
        const plan=marketSyncPlan(symbol,target,!automatic),existing=plan.cache,attemptedAt=new Date().toISOString();
        const [priceResult,dividendResult]=await Promise.allSettled([
          plan.priceNeeded?fetchFinMindData('TaiwanStockPrice',symbol,plan.priceStart,target,{signal:task.signal}):Promise.resolve(null),
          plan.dividendNeeded?fetchFinMindData('TaiwanStockDividend',symbol,plan.dividendStart,'2100-01-01',{signal:task.signal}):Promise.resolve(null),
        ]);
        task.check();
        const failedParts=[];
        let splits = existing.splits || [], splitCheckedThrough = existing.splitCheckedThrough || null, splitError = null;
        try {
          if (!splitRows) throw Error(splitFailure || '分割清單尚未取得');
          splits = normaliseSplitEvents(splitRows, symbol, target);
          splitCheckedThrough = target;
        } catch (error) {
          splitError = error.message;
          failedParts.push(`分割：${splitError}`);
        }
        let prices=existing.prices||[],dividends=existing.dividends||[];
        let priceCoverageFrom=existing.priceCoverageFrom||firstMarketDate(existing),priceCheckedThrough=checkedThrough(existing,'price');
        let dividendCoverageFrom=existing.dividendCoverageFrom||null,dividendCheckedThrough=checkedThrough(existing,'dividend');
        let missingTargetPrice = false;
        if(plan.priceNeeded && priceResult.status==='fulfilled') {
          const incoming=priceResult.value.filter(row=>row.date && row.close!=null).map(row=>({date:row.date,close:Number(row.close),open:row.open,high:row.max,low:row.min,volume:row.Trading_Volume}));
          prices=mergeRows(prices,incoming,row=>row.date);
          priceCoverageFrom=dateMin(priceCoverageFrom,plan.priceStart);
          const latestPriceDate = lastMarketDate({ prices });
          priceCheckedThrough = latestPriceDate ? dateMin(target, latestPriceDate) : null;
          missingTargetPrice = !latestPriceDate || latestPriceDate < target;
          if (missingTargetPrice) {
            failedParts.push(`價格：${target} 收盤資料尚未取得（來源尚未更新或個股無報價），保留舊價格並稍後重試`);
          }
        } else if(plan.priceNeeded)failedParts.push(`價格：${priceResult.reason?.message||'同步失敗'}`);
        if(plan.dividendNeeded && dividendResult.status==='fulfilled') {
          dividends = mergeRows([], normaliseMarketDividends(dividendResult.value), dividendKey);
          dividendCoverageFrom=plan.dividendStart;dividendCheckedThrough=target;
        } else if(plan.dividendNeeded)failedParts.push(`股息：${dividendResult.reason?.message||'同步失敗'}`);
        const info=infoBySymbol.get(symbol)||{};
        const retryCount=failedParts.length?Number(existing.retryCount||0)+1:0;
        const onlyMissingTargetPrice = missingTargetPrice && failedParts.length === 1;
        const retryAfter = !failedParts.length ? null : onlyMissingTargetPrice
          ? missingPriceRetryAfter(target, retryCount)
          : new Date(Date.now()+Math.min(60,MARKET_RETRY_BASE_MINUTES*2**Math.max(0,retryCount-1))*60000).toISOString();
        return {
          ...existing, id:`finmind:${symbol}`, symbol, prices, dividends, splits, splitCheckedThrough, splitError,
          name:info.stock_name || existing.name || null, securityType:info.type || existing.securityType || null,
          source:'FINMIND',
          dividendSchemaVersion:plan.dividendNeeded && dividendResult.status === 'fulfilled'
            ? DIVIDEND_CACHE_VERSION : existing.dividendSchemaVersion,
          priceCoverageFrom, priceCheckedThrough, dividendCoverageFrom, dividendCheckedThrough,
          lastAttemptAt:attemptedAt,
          lastSuccessAt:failedParts.length ? existing.lastSuccessAt || null : attemptedAt,
          syncedAt:failedParts.length ? existing.syncedAt || null : attemptedAt,
          syncStatus:failedParts.length ? (prices.length ? 'PARTIAL' : 'ERROR') : 'READY',
          syncErrors:failedParts, retryCount, retryAfter,
        };
      }

      // At most four FinMind requests at once. Settle the whole batch before
      // committing, so cancellation cannot leave a writer running after reset.
      const batchSize = 2;
      for (let i = 0; i < symbols.length; i += batchSize) {
        task.check();
        const batch = symbols.slice(i, i + batchSize);
        syncProgress = `市場資料更新中：${i + batch.length} / ${symbols.length}（${batch.join('、')}）`;
        refreshSyncProgress();
        const results = await Promise.allSettled(batch.map(prepareMarketCache));
        task.check();
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        const updates = results.map(result => result.value);
        await marketCacheRepository.saveMany(updates);
        task.check();
        marketCaches = [...marketCaches.filter(row => !batch.includes(row.symbol)), ...updates];
        for (const { symbol, syncErrors } of updates) {
          if (syncErrors.length) failures.push(`${symbol}（${syncErrors.join('；')}）`);
        }
      }
      task.check();
      await saveMarketSyncState({marketAutoSyncPausedUntil:null,lastMarketSyncAttemptDate:today(),lastSuccessfulMarketSyncDate:failures.length?marketSyncState().lastSuccessfulMarketSyncDate:today()});
      task.check();
      const closeNote=isWaitingForTodayClose()?'；今日資料約 17:30 後更新':'';
      const syncMessage=failures.length?`完成，但 ${failures.length} 檔有資料未更新，系統稍後重試`:`已${automatic?'自動':''}同步 ${symbols.length} 檔市場資料${closeNote}`;
      if (failures.length || !automatic) toast(syncMessage, { background:automatic });
      if(failures.length)console.warn('Market sync failures:',failures);
    });
  } catch(error) {
    if(error.name!=='AbortError')failure=error;
  } finally {
    syncProgress='';marketSyncInProgress=false;
    if(!dataMaintenance){
      refreshMarketView();
      scheduleMarketSyncCheck();
      if (failure && revision === dataRevision) {
        reportOperationError(failure, '市場資料更新失敗', () => revision === dataRevision && syncMarket());
      }
    }
  }
}
const BUDGET_SUGGESTIONS = [
  {category:'FOOD',name:'餐費',frequency:'MONTHLY'}, {category:'HOUSING',name:'房租／房貸與管理費',frequency:'MONTHLY'}, {category:'INSURANCE_TAX',name:'保險與稅金'}, {category:'HEALTHCARE',name:'醫療與健康檢查'}, {category:'REPLACEMENT',name:'手機、電腦與家電汰換'}, {category:'TRANSPORT',name:'交通工具保養與維修'}, {category:'FAMILY_SOCIAL',name:'家庭支援與人情往來'}
];
async function seedBudgetPlan() {
  const now=new Date().toISOString(), plan={ id:'default', name:'我的退休生活預算', currency:'TWD', bufferRateBps:0, selectedTarget:'NEEDS_AND_WANTS', source:'ITEMIZED', completenessReminderDismissedAt:null, createdAt:now, updatedAt:now };
  await budgetPlanRepository.save(plan); budgetPlans=[plan]; budgetItems=[]; await saveSettingsPatch({monthlyExpenseTarget:0});
}
function budgetPlan() { return budgetPlans[0] || null; }
function annualBudget(item) { return calculateAnnualBudget(item); }
function currentYearMonth() { return today().slice(0,7); }
function currentAnnualBudget(item) { return calculateBudgetSummaryAt({selectedTarget:'NEEDS_AND_WANTS',bufferRateBps:0},[{...item,isActive:true}],{inflationRate:Number(settings.retirementInflationRate)/100,asOfMonth:currentYearMonth(),fallbackBaseMonth:currentYearMonth()}).targetAnnual; }
function budgetSummary(asOfMonth = currentYearMonth(), plan = budgetPlan()) { return calculateBudgetSummaryAt(plan, budgetItems, { inflationRate:Number(settings.retirementInflationRate)/100, asOfMonth, fallbackBaseMonth:currentYearMonth() }); }
function currentMonthlyTarget() { return budgetSummary().targetMonthly; }
function projectionMonthlyContribution() { return normaliseProjectionSetting(settings.retirementMonthlyContribution,0,0,10000000); }
// Data attributes are strings. Legacy numeric keys must remain distinct from
// string keys such as "42". A valid string ID never starts with "#".
function recordKey(id) {
  return typeof id === 'number' ? '#' + id : id;
}

function budgetItemCard(item, index, total) {
  const annual = currentAnnualBudget(item);
  const cadence = item.calculationMode === 'REPLACEMENT' ? `每 ${item.replacementCycleYears} 年汰換`
    : item.frequency === 'EVERY_N_MONTHS' ? `每 ${item.intervalCount} 個月`
    : item.frequency === 'EVERY_N_YEARS' ? `每 ${item.intervalCount} 年` : BUDGET_FREQUENCIES[item.frequency];
  const safeId = escapeHtml(recordKey(item.id));
  const itemName = escapeHtml(item.name);
  const inactive = item.isActive === false;
  const toggleLabel = inactive ? '啟用' : '停用';
  const basis = item.adjustForInflation === false ? '固定金額 · 不隨通膨'
    : `${escapeHtml(item.amountBaseMonth || currentYearMonth())} 幣值 · 隨通膨調整`;
  const orderButton = (direction, label, disabled) => `<button type="button" class="icon-order"
    aria-label="將${itemName}${label}" title="${label}" data-budget-move="${direction}"
    data-budget-id="${safeId}" data-budget-bucket="${escapeHtml(item.bucket)}" ${disabled ? 'disabled' : ''}>
    ${direction === 'up' ? '↑' : '↓'}</button>`;
  return `<article class="budget-item${inactive ? ' is-inactive' : ''}">
    <span class="budget-item-icon">${budgetIcon(item.category)}</span>
    <div class="budget-item-copy">
      ${budgetReorderMode ? `<b>${itemName}</b>` : `<button type="button" class="budget-edit-action" data-budget-edit="${safeId}" aria-label="編輯${itemName}"><b>${itemName}</b>${budgetIcon('edit')}</button>`}<span class="budget-category">${BUDGET_CATEGORIES[item.category] || '其他'}</span>
      ${inactive ? '<span class="budget-disabled">已停用</span>' : ''}
    </div>
    <div class="budget-item-detail">
      <span>${escapeHtml(cadence)} ${fmt(item.occurrenceAmount)}</span>
      <span class="budget-price-basis">${basis}</span>
      ${item.note ? `<p>${escapeHtml(item.note)}</p>` : ''}
    </div>
    <div class="budget-item-values"><strong>${fmt(budgetAnnualView ? annual : annual / 12)}<small>／${budgetAnnualView ? '年' : '月'}</small></strong></div>
    <div class="budget-item-actions">
      ${budgetReorderMode ? `<div class="budget-order-controls">
        ${orderButton('up', '上移', index === 0)}${orderButton('down', '下移', index === total - 1)}
      </div>` : `
      <button type="button" class="budget-inline-toggle" data-budget-toggle="${safeId}" role="switch"
        aria-checked="${!inactive}" aria-label="啟用${itemName}" title="${toggleLabel}"><span></span></button>
      <button type="button" class="icon-danger budget-inline-delete" aria-label="刪除${itemName}" title="刪除" data-budget-delete="${safeId}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>
      </button>
      <details class="budget-item-menu" name="budget-item-actions">
        <summary aria-label="${itemName}更多操作" title="更多操作">⋯</summary>
        <div class="budget-item-menu-popover">
          <button type="button" data-budget-toggle="${safeId}">${toggleLabel}</button>
          <button type="button" class="danger" data-budget-delete="${safeId}">刪除</button>
        </div>
      </details>`}
    </div>
  </article>`;
}

function budgetGoalSettingsPanel(summary=budgetSummary(), plan=budgetPlan()) {
  const bufferRate=Number(plan?.bufferRateBps||0)/100, selectedIdeal=plan?.selectedTarget!=='NEEDS_ONLY';
  const isOpen = document.querySelector('#budgetGoalSettings')?.open;
  return `<details id="budgetGoalSettings" class="panel budget-goal-settings" ${isOpen ? 'open' : ''}>
    <summary><span><b>進階設定</b><small>覆蓋率基準、安全緩衝與年通膨率</small></span></summary>
    <div class="settings-preference-grid"><div class="buffer-setting budget-target-setting"><label for="budgetTargetMode">覆蓋率比較基準</label><small id="budgetTargetHint">${budgetTargetHint(summary)}</small><select aria-describedby="budgetTargetHint" id="budgetTargetMode"><option value="NEEDS_AND_WANTS" ${selectedIdeal?'selected':''}>理想生活線（需要＋想要）</option><option value="NEEDS_ONLY" ${!selectedIdeal?'selected':''}>最低生活線（只算需要）</option></select></div><div class="buffer-setting"><b>安全緩衝率</b><small>為漏項與價格波動預留空間。</small><div class="buffer-controls" role="group" aria-label="安全緩衝率">${[0,5,10,15].map(rate=>`<button type="button" data-buffer-rate="${rate}" class="${bufferRate===rate?'active':''}" aria-pressed="${bufferRate===rate}">${rate}%</button>`).join('')}<label>自訂 <input id="customBufferRate" type="number" min="0" max="50" step="1" inputmode="numeric" value="${bufferRate}" aria-label="自訂安全緩衝率" />%</label></div></div><div class="buffer-setting budget-inflation-setting" tabindex="-1"><div class="budget-inflation-copy"><label for="budgetInflationRate">年通膨率</label><small>${budgetEditorOpen?'請先完成或取消項目編輯。':'依各項支出的設定換算幣值，與退休試算共用。'}</small></div><div class="budget-inflation-controls"><input id="budgetInflationRate" name="inflationRate" type="number" min="0" max="10" step="any" inputmode="decimal" required value="${escapeHtml(settings.retirementInflationRate)}" ${budgetEditorOpen?'disabled':''} /><span>%</span></div></div></div></details>`;
}
function budgetEditor() {
  return renderBudgetEditor({ existing:budgetItems.find(item => recordKey(item.id) === budgetEditId), draft:budgetDraft, asOfMonth:currentYearMonth() });
}
function budgetEmptyState() {
  const shortcut = (item, index) => `<button class="suggestion" type="button" data-budget-suggestion="${index}"><b>${item.name}</b><span aria-hidden="true">＋</span></button>`;
  return `<section class="panel budget-empty" aria-labelledby="budget-shortcuts-title">
    <h2 id="budget-shortcuts-title">從最熟悉的一筆開始</h2>
    <p>選一個常見項目，或用上方按鈕自訂。</p>
    <div class="budget-suggestions">${BUDGET_SUGGESTIONS.slice(0, 3).map(shortcut).join('')}</div>
    <details class="budget-more-suggestions"><summary>更多支出項目</summary>
      <div class="budget-suggestions">${BUDGET_SUGGESTIONS.slice(3).map((item, index) => shortcut(item, index + 3)).join('')}</div>
    </details>
  </section>`;
}
function stepBannerIcon(kind) {
  return kind === 'success'
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.1V12a8 8 0 1 1-4.7-7.3"/><path d="m9 11 3 3L22 4"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M22 12h-3M12 22v-3M2 12h3"/></svg>';
}
function contextualStepBanner(currentPage, onboarding = getOnboardingState(), showCompletionNotice = onboardingCompletionNoticeVisible) {
  if (onboarding.isComplete && showCompletionNotice) {
    return `<section class="step-banner is-done" role="status" aria-label="新手引導已完成"><div class="step-banner-icon">${stepBannerIcon('success')}</div><div class="step-banner-content"><b>完成！兩項基礎資料已備齊</b><p>現在可以查看股息能支付幾成退休生活費，以及持股資產的成長軌跡。</p></div><div class="step-banner-actions"><button class="primary" data-step-action="overview">查看投資總覽 →</button></div></section>`;
  }
  if (onboarding.isComplete) return '';
  if (currentPage === 'budget') {
    if (!onboarding.budgetDone) return '';
    return `<section class="step-banner" role="region" aria-label="下一步提示"><div class="step-banner-icon">${stepBannerIcon('target')}</div><div class="step-banner-content"><b>下一步：加入持股資料</b><p>生活費已加入；再匯入券商 CSV 或新增買進交易，就能查看完整分析。</p></div><div class="step-banner-actions"><button class="primary" data-step-action="transactions">前往加入持股 →</button><button class="secondary" data-step-action="overview">返回總覽</button></div></section>`;
  }
  if (currentPage === 'transactions') {
    if (!onboarding.holdingsDone) {
      const budgetHint = !onboarding.budgetDone ? '生活費尚未新增，也可以先完成這一步。' : '完成後即可回到總覽查看分析。';
      return `<section class="step-banner" role="region" aria-label="新手引導提示"><div class="step-banner-icon">${stepBannerIcon('target')}</div><div class="step-banner-content"><b>第 2 步：加入持股資料</b><p>匯入券商 CSV，或手動新增一筆買進交易。${budgetHint}</p></div>${!onboarding.budgetDone ? '<div class="step-banner-actions"><button class="secondary" data-step-action="budget" data-budget-intent="add">先新增生活費 →</button></div>' : ''}</section>`;
    }
    if (!onboarding.budgetDone) {
      return `<section class="step-banner" role="region" aria-label="下一步提示"><div class="step-banner-icon">${stepBannerIcon('target')}</div><div class="step-banner-content"><b>下一步：新增一筆生活費</b><p>持股資料已加入；再設定每月生活費，就能計算生活費覆蓋程度。</p></div><div class="step-banner-actions"><button class="primary" data-step-action="budget" data-budget-intent="add">前往新增生活費 →</button><button class="secondary" data-step-action="overview">返回總覽</button></div></section>`;
    }
  }
  return '';
}
function renderBudgetSummary(summary, hasItems = budgetItems.length > 0) {
  if (!hasItems) return `<section class="budget-summary-grid">
    <div class="panel budget-total"><h2>退休後每月需要</h2><div class="budget-amount">
      <strong>尚未設定</strong><p>新增第一筆支出後，就能看見每月目標。</p></div></div>
  </section>`;
  const selectedTarget = summary.plan?.selectedTarget === 'NEEDS_ONLY' ? 'NEEDS_AND_WANTS' : 'NEEDS_ONLY';
  const other = budgetSummary(summary.asOfMonth, { ...summary.plan, selectedTarget });
  const dividends = metrics().div;
  const { incomePending } = currentYearDividends(dividends);
  const options = {
    average:incomePending ? null : dividends.avg,
    pending:transactions.length ? '配息資料待同步' : '待加入持股',
    expanded:document.querySelector('.budget-difference')?.open,
  };
  return `<section class="budget-summary-grid" aria-label="退休生活費摘要">${budgetHighlights(summary, other, options)}</section>`;
}

function refreshBudgetSummary(summary) {
  const grid = document.querySelector('.budget-summary-grid');
  if (!grid) return;
  const focused = grid.contains(document.activeElement) ? document.activeElement : null;
  const index = [...grid.querySelectorAll('button,summary')].indexOf(focused);
  grid.outerHTML = renderBudgetSummary(summary);
  bindBudgetHighlights();
  if (index >= 0) document.querySelectorAll('.budget-summary-grid button, .budget-summary-grid summary')[index]?.focus({preventScroll:true});
}

function refreshBudgetPreferences() {
  const summary = budgetSummary();
  refreshBudgetSummary(summary);
  const rate = Number(summary.plan?.bufferRateBps || 0) / 100;
  for (const button of document.querySelectorAll('[data-buffer-rate]')) {
    const selected = Number(button.dataset.bufferRate) === rate;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  const custom = document.querySelector('#customBufferRate');
  if (custom && document.activeElement !== custom) custom.value = String(rate);
  const mode = document.querySelector('#budgetTargetMode');
  if (mode) mode.value = summary.plan.selectedTarget;
  const exclusion = document.querySelector('.budget-want .budget-group-exclusion');
  if (exclusion) exclusion.hidden = summary.plan.selectedTarget !== 'NEEDS_ONLY';
  const hint = document.querySelector('#budgetTargetHint');
  if (hint) hint.textContent = budgetTargetHint(summary);
}
function budgetTargetHint(summary) {
  const base = summary.plan?.selectedTarget === 'NEEDS_ONLY' ? '只含基本需要' : '含基本需要與品質想要';
  return `${base}，另加安全緩衝。每月目標 ${fmt(summary.targetMonthly)}。`;
}
function budgetListSection(bucket, title, items, annual, excluded = false) {
  const rows = items.map((item, index) => budgetItemCard(item, index, items.length)).join('');
  const active = items.filter(item => item.isActive !== false).length;
  const count = active === items.length ? `${active} 項` : `已啟用 ${active}／${items.length} 項`;
  const hidden = budgetListFilter && budgetListFilter !== bucket;
  const defaultCollapsed = bucket === 'WANT' && budgetItems.some(item => item.bucket === 'NEED');
  const collapsed = !budgetReorderMode && (collapsedBudgetGroups.get(bucket) ?? defaultCollapsed);
  return `<section class="budget-list-section budget-${bucket === 'NEED' ? 'need' : 'want'}" aria-labelledby="budget-list-${bucket}" ${hidden ? 'hidden' : ''}>
    <h3 id="budget-list-${bucket}"><button type="button" class="budget-list-section-heading"
      data-budget-group="${bucket}" aria-expanded="${!collapsed}" aria-controls="budget-items-${bucket}">
      <span class="budget-key">${title}</span>
      <span>${count}</span>
      ${bucket === 'WANT' && items.length ? `<span class="budget-group-exclusion" ${excluded ? '' : 'hidden'}>未計入目標</span>` : ''}
      ${items.length ? `<b>${fmt(budgetAnnualView ? annual : annual / 12)}</b>` : ''}
      ${budgetIcon('down')}
    </button></h3>
    <div class="budget-items" id="budget-items-${bucket}" ${collapsed ? 'hidden' : ''}>${rows || `<p class="budget-filter-empty">尚未有${title}項目。</p>`}</div>
  </section>`;
}

function budgetList(summary) {
  const ordered = orderedBudgetItems(budgetItems);
  const needs = ordered.filter(item => item.bucket === 'NEED');
  const wants = ordered.filter(item => item.bucket === 'WANT');
  const canSort = needs.length > 1 || wants.length > 1;
  return `<section class="panel budget-list">
    <div class="panel-title">
      <h2>生活支出項目</h2>
      <div class="budget-list-actions">
        <div class="budget-tabs" role="group" aria-label="支出金額週期">
          <button type="button" data-budget-period="month" aria-pressed="${!budgetAnnualView}">月均</button>
          <button type="button" data-budget-period="year" aria-pressed="${budgetAnnualView}">全年</button>
        </div>
        ${canSort || budgetReorderMode ? `<button class="text-button budget-reorder-button" type="button"
          data-budget-reorder aria-pressed="${budgetReorderMode}">${budgetIcon(budgetReorderMode ? 'check' : 'sort')}${budgetReorderMode ? '完成排序' : '調整順序'}</button>` : ''}
      </div>
    </div>
    ${budgetListFilter ? '<button type="button" class="text-button" data-budget-filter="">顯示全部支出 ×</button>' : ''}
    ${budgetReorderMode ? '<p class="budget-sort-hint">用上下箭頭調整同一類別內的順序，完成後點「完成排序」。</p>' : ''}
    ${budgetListSection('NEED', '基本需要', needs, summary.needsAnnual)}
    ${budgetListSection('WANT', '品質想要', wants, summary.wantsAnnual, summary.plan.selectedTarget === 'NEEDS_ONLY')}
    <button type="button" class="text-button budget-list-add">＋ 新增支出</button>
  </section>`;
}

function livingBudgetPage() {
  const summary = budgetSummary();
  const hasItems = budgetItems.length > 0;
  const undo = budgetUndoItem ? `<section class="budget-undo" role="status">已刪除「${escapeHtml(budgetUndoItem.name)}」<button id="undoBudgetDelete">復原</button></section>` : '';
  return `<section class="budget-page ${budgetReorderMode ? 'is-reordering' : ''}">
    ${undo}
    ${budgetEditorOpen ? budgetEditor() : ''}
    ${renderBudgetSummary(summary, hasItems)}
    ${contextualStepBanner('budget')}
    ${hasItems ? budgetList(summary) : budgetEmptyState()}
    ${budgetGoalSettingsPanel(summary, summary.plan)}
  </section>`;
}

function navIcon(id) {
  const paths={
    overview:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    upcoming:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    dividends:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 15l2.5 2.5L16 13"/>',
    budget:'<path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h15v8a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V7"/><path d="M21 13h-4a2 2 0 1 0 0 4h4"/>',
    'retirement-calculator':'<path d="M8 3h8m-6 0v6L4 18a2 2 0 0 0 1.7 3h12.6a2 2 0 0 0 1.7-3l-6-9V3M7 14h10"/>',
    transactions:'<rect x="3" y="12" width="4" height="9" rx="1"/><rect x="10" y="3" width="4" height="18" rx="1"/><rect x="17" y="8" width="4" height="13" rx="1"/>',
    'stock-comparison':'<path d="M3 3v18h18M6 16l4-6 4 3 6-8M6 19l4-3 4 2 6-5"/>',
    'market-data':'<path d="M20 10a8 8 0 0 0-14-3l-2 3m0-6v6h6m-6 4a8 8 0 0 0 14 3l2-3m0 6v-6h-6"/>',
    settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6 1.7 1.7 0 0 0 10 3v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/>'
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[id]||''}</svg>`;
}
let settingsTab = 'general';

function settingsPage() {
  const tabs = { general:'一般偏好', chart:'資產走勢', data:cloudUser ? '帳號與資料' : '資料管理' };
  const panel = (key, content) => `<div class="settings-panel" id="settings-${key}" role="tabpanel"
    aria-labelledby="tab-${key}" ${key === settingsTab ? '' : 'hidden'}>${content}</div>`;
  return `<section class="settings-page">
    <div role="tablist" aria-label="設定分類" class="settings-tabs">
      ${Object.entries(tabs).map(([key, title]) => `<button role="tab" id="tab-${key}" data-tab="${key}" aria-controls="settings-${key}"
        aria-selected="${key === settingsTab}" tabindex="${key === settingsTab ? 0 : -1}">${title}</button>`).join('')}
    </div>
    ${panel('general', `
      <section class="panel appearance">
        <div class="panel-title"><div><h2>外觀主題</h2><p>首頁、退休試算與儀表板共用這個瀏覽器的主題。</p></div></div>
        <sj-theme variant="choices"></sj-theme>
      </section>
      <section class="panel preference-row">
        <div><h2>資產走勢</h2><p>調整里程碑、交易事件點和提示內容。</p></div>
        <button type="button" id="editChartPreferences">編輯圖表設定 →</button>
      </section>`)}
    ${panel('chart', chartSettingsPanel())}
    ${panel('data', `${accountSettingsPanel()}
      <section class="panel">
        <div class="preference-row">
          <div><h2>備份與還原</h2><p>包含交易、退休生活預算、試算條件與所有設定。</p></div>
          <div class="setting-actions"><button class="secondary" id="backup">匯出 JSON 備份</button>
            <label class="file-label secondary">匯入 JSON 備份<input id="restore" type="file" accept="application/json,.json" aria-label="匯入 JSON 備份" /></label>
          </div>
        </div>
        <div class="preference-row">
          <div><h2>市場快取</h2><p>清除後可重新同步，不影響交易與退休生活預算。</p></div>
          <button class="secondary" id="clearMarket">清除市場快取</button>
        </div>
      </section>
      <section class="panel preference-row settings-danger-card">
        <div><h2>清除全部個人資料</h2><p>永久刪除${cloudUser ? '目前登入帳號' : '目前瀏覽器'}的交易、退休生活預算與試算設定，並清除這台裝置的市場快取。</p></div>
        <button class="danger" id="clearAll">清除全部個人資料</button>
      </section>`)}
    <p id="settingsSaveStatus" class="settings-save-status" role="status"></p>
  </section>`;
}

function bindSettingsTabs() {
  const tabs = [...document.querySelectorAll('.settings-tabs [role="tab"]')];
  function selectTab(next) {
    settingsTab = next.dataset.tab;
    for (const tab of tabs) {
      const active = tab === next;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    next.focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      const keys = { ArrowLeft:index - 1, ArrowRight:index + 1, Home:0, End:tabs.length - 1 };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      selectTab(tabs[(keys[event.key] + tabs.length) % tabs.length]);
    });
  });
  document.querySelector('#editChartPreferences')?.addEventListener('click', () => {
    selectTab(document.querySelector('#tab-chart'));
    document.querySelector('.settings-tabs').scrollIntoView({ block:'start' });
  });

  // Every inline SVG needs its own gradients, masks and IDs.
  const landscape = coverageLandscape(100, { decorative:true });
  for (const input of document.querySelectorAll('.appearance input[name="appearance"]')) {
    const scene = tone => landscape.replaceAll('sj-', `sj-${input.value}-${tone}-`)
      .replace('class="journey-landscape"', `class="journey-landscape preview-${tone}"`)
      .replace('<svg ', '<svg preserveAspectRatio="xMidYMin slice" ');
    const art = input.value === 'system' ? scene('light') + scene('dark') : scene(input.value);
    input.parentElement.insertAdjacentHTML('afterbegin', `<div class="theme-scene" aria-hidden="true">${art}</div>`);
  }
}

function facebookCommunityCard(placement) {
  return `<section class="facebook-community facebook-community--${placement}" aria-label="Facebook 社群">
    <a class="facebook-community-link" href="https://www.facebook.com/profile.php?id=61593829663446" target="_blank" rel="noopener noreferrer" aria-label="FB 粉絲頁（另開分頁）">
      <svg class="facebook-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073c0 6.025 4.388 11.02 10.125 11.927v-8.437H7.078v-3.49h3.047v-2.66c0-3.026 1.792-4.697 4.533-4.697 1.312 0 2.686.235 2.686.235v2.971h-1.513c-1.491 0-1.956.931-1.956 1.887v2.264h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.098 24 12.073z"/></svg>
      <span>FB 粉絲頁</span>
      <svg class="facebook-external-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M7 17 17 7M7 7h10v10"/></svg>
    </a>
  </section>`;
}
function dashboardSidebar() {
  const groups = { overview:'我的退休計畫', 'market-data':'工具與管理' };
  const navigation = Object.entries(PAGE_LABELS).map(([id, name]) => {
    const heading = groups[id] ? `<p class="nav-section-label">${groups[id]}</p>` : '';
    const active = page === id ? 'class="active" aria-current="page"' : '';
    return `${heading}<button type="button" data-page="${id}" ${active}><i>${navIcon(id)}</i><span>${name}</span></button>`;
  }).join('');
  return `<aside>
    <div class="sidebar-heading">
      <a class="brand" href="#overview"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 18 18 5M9 5h9v9"/></svg></span><b>存股退休</b><em>STOCK JOURNEY</em></a>
      <button class="mobile-menu-toggle" type="button" aria-label="開啟菜單" aria-controls="mobileNavigationPanel" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
    </div>
    <div class="mobile-nav-panel" id="mobileNavigationPanel">
      <div class="mobile-nav-heading">
        <div><b>頁面導覽</b><span>目前：${PAGE_LABELS[page]}</span></div>
        <button class="mobile-nav-close" type="button" aria-label="關閉菜單"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
      </div>
      <nav aria-label="主要導覽">${navigation}</nav>
      <sj-theme variant="menu"></sj-theme>
      ${facebookCommunityCard('sidebar')}
      <div class="privacy">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>
        <b>${personalStorageLabel()}</b><a href="#settings" data-page="settings" data-open-data>備份與設定 <span aria-hidden="true">→</span></a>
      </div>
    </div>
    <button class="mobile-nav-backdrop" type="button" aria-label="關閉菜單" aria-hidden="true" tabindex="-1"></button>
  </aside>`;
}

function render() {
  if (isCloudMode() && !cloudUser) return;
  if (page === 'transactions' && formDrafts.has('transactionForm')) {
    transactionEditId = formDrafts.get('transactionForm').recordId;
    transactionModalOpen = true;
  }
  disposeHoldingTrend(false);
  accountMenuCleanup?.();
  accountMenuCleanup = null;
  document.body?.classList.remove('mobile-nav-open');
  const m = page === 'overview' ? metrics() : null;
  root.innerHTML = `<div class="shell">${dashboardSidebar()}<main id="main-content" tabindex="-1">${header()}${page === 'budget' ? '' : facebookCommunityCard('mobile')}${splitDataNotice()}${page === 'overview' ? blueDashboardOverview(m) : page === 'budget' ? livingBudgetPage() : page === 'retirement-calculator' ? retirementCalculatorPage() : page === 'transactions' ? transactionsPage() : page === 'stock-comparison' ? comparisonPage.render() : page === 'market-data' ? marketDataPage() : page === 'settings' ? settingsPage() : dividendsPage()}${page === 'budget' ? facebookCommunityCard('mobile') : ''}</main></div>${transactionModal()}${aiImportGuide()}`;
  formDrafts.bind(document.querySelector('#budgetItemForm'), budgetEditId);
  formDrafts.bind(document.querySelector('#transactionForm'), transactionEditId);
  bind();
  bindAccountControls();
}

function accountSaveLabel() {
  if (page === 'retirement-calculator' && projectionInvalid) return '試算條件尚未儲存';
  if (accountSaveState.state === 'saving' || projectionAutosave.hasScheduled || chartSettingsAutosave.hasScheduled) return '儲存中…';
  if (accountSaveState.state === 'error') return accountSaveState.error?.status === 401 ? '登入已過期' : '儲存失敗';
  if (unsavedAccountForm()) return '表單尚未送出';
  return accountSaveState.state === 'saved' ? '已儲存' : '';
}

function updateAccountSaveState(next) {
  // A later successful save can replace the status before logout finishes waiting.
  if (logoutInProgress && next !== accountSaveState && next.error) logoutWriteError ??= next.error;
  accountSaveState = next;
  const status = document.querySelector('#accountSaveStatus');
  if (status) {
    status.textContent = accountSaveLabel();
    status.dataset.state = next.state;
  }
}

function accountControls() {
  if (!cloudUser) return '';
  const name = String(cloudUser.name || '我的帳號');
  const shortName = name.trim().split(/\s+/)[0] || '帳號';
  const initial = Array.from(name.trim())[0] || '我';
  return `<div class="account-controls"><span id="accountSaveStatus" class="account-save-state" data-state="${accountSaveState.state}" role="status" aria-live="polite">${accountSaveLabel()}</span><div class="account-disclosure" id="accountDisclosure"><button type="button" class="account-toggle" id="accountToggle" aria-expanded="false" aria-controls="accountPanel" aria-label="帳號選單，${escapeHtml(name)}"><span class="account-avatar" aria-hidden="true">${escapeHtml(initial)}</span><span class="account-short-name">${escapeHtml(shortName)}</span><svg class="account-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4"/></svg></button><section class="account-popover" id="accountPanel" aria-label="我的帳號" hidden><div class="account-identity"><b>${escapeHtml(name)}</b><span>${escapeHtml(cloudUser.email)}</span><small>使用 Google 帳號登入</small></div><div class="account-links"><a href="#settings" data-page="settings" data-open-data>設定與備份</a><button type="button" id="accountLogout">登出</button></div></section></div></div>`;
}

function accountSettingsPanel() {
  if (!cloudUser) return '';
  const name = String(cloudUser.name || '我的帳號');
  return `<section class="panel account-settings">
    <span class="account-avatar" aria-hidden="true">${escapeHtml(Array.from(name)[0])}</span>
    <div><h2>${escapeHtml(name)}</h2><p>${escapeHtml(cloudUser.email)}</p>
    <p>使用 Google 帳號登入。已儲存的交易與退休規劃保存在此帳號，其他裝置重新載入後可取得更新。</p></div>
  </section>`;
}

function accountFormSignature(form) {
  return JSON.stringify([...form.querySelectorAll('input, select, textarea')]
    .filter(field => field.type !== 'file')
    .map(field => [field.name || field.id, ['checkbox', 'radio'].includes(field.type) ? field.checked : field.value]));
}

function unsavedAccountForm() {
  return ['#transactionForm', '#budgetItemForm'].map(selector => document.querySelector(selector))
    .find(form => form?.dataset.accountInitialValue != null && form.dataset.accountInitialValue !== accountFormSignature(form)) ||
    (formDrafts.has('budgetItemForm') || formDrafts.has('transactionForm') ? root : null);
}

function bindAccountControls() {
  if (!cloudUser) return;
  accountMenuCleanup = bindAccountMenu({
    container:document.querySelector('#accountDisclosure'),
    toggle:document.querySelector('#accountToggle'),
    panel:document.querySelector('#accountPanel'),
  });
  document.querySelector('#accountLogout')?.addEventListener('click', uiAction(logoutCloudAccount, '無法登出'));
  for (const selector of ['#transactionForm', '#budgetItemForm']) {
    const form = document.querySelector(selector);
    if (form) {
      form.dataset.accountInitialValue = accountFormSignature(form);
      const refreshStatus = () => updateAccountSaveState(accountSaveState);
      form.addEventListener('input', refreshStatus);
      form.addEventListener('change', refreshStatus);
    }
  }
  updateAccountSaveState(accountSaveState);
}
function splitDataNotice() {
  if (['stock-comparison', 'settings', 'budget'].includes(page) || !transactions.length) return '';
  const symbols = [...transactionsBySymbol(transactions).keys()];
  const target = marketTargetDate();
  const missing = symbols.filter(symbol => !splitCoverageComplete(cacheFor(symbol), target));
  const hasEvents = symbols.some(symbol => cacheFor(symbol)?.splits?.length);
  if (missing.length) return `<div class="split-warning" role="status"><b>分割資料尚未完整確認</b><p>${missing.map(escapeHtml).join('、')} 的股數、市值、損益、股息與退休試算暫供參考；請同步市場資料。已知分割仍會套用。</p></div>`;
  if (!hasEvents) return '';
  return '<p class="split-method-note">已按已知分割／反分割及面額變更調整。原始交易保留；請勿再以「配股」重複補入分割股數。反分割零股採等值估算，未計現金結算。</p>';
}
function splitEventDetails(stock) {
  const events = stock.splits || [];
  if (!events.length) return '';
  return `<details class="split-events"><summary>分割與面額變更紀錄（${events.length}）</summary><p>股數倍率由參考價校驗推得；行情表保留原始價格，漲跌幅使用調整後的前收盤價。</p><ul>${events.map(event => `<li>${escapeHtml(event.date)} · ${escapeHtml(event.type)} · 股數 × ${Number(event.ratio.toPrecision(8))}</li>`).join('')}</ul></details>`;
}
function header() {
  const subtitles = {
    budget: budgetItems.length ? '管理生活支出，掌握退休後每月需要多少。' : '先記下一筆日常支出，開始建立退休生活費目標。',
    'retirement-calculator': '結合持股、生活預算與投入計畫，推算退休時間。',
    transactions: '查看持股配置與交易紀錄。',
    'stock-comparison': '同一段時間，從同一個起點看表現。',
    settings: cloudUser ? '顯示方式與雲端帳號資料管理。' : '顯示方式與本機資料管理。',
  };
  const status = subtitles[page]
    ? `<p class="page-subtitle">${subtitles[page]}</p>`
    : `<p class="market-as-of" role="status" aria-live="polite" aria-atomic="true">市場資料：${escapeHtml(marketHeaderLabel())}</p>`;
  const budgetAction = page === 'budget'
    ? `<button class="primary budget-add-button" type="button" id="startBudget" aria-expanded="${budgetEditorOpen}">＋ 新增一筆生活費</button>`
    : '';
  return `<header class="page-header${cloudUser ? ' has-account' : ''}${budgetAction ? ' budget-page-header' : ''}">
    <div class="page-heading"><h1>${PAGE_LABELS[page]}</h1>${status}</div>
    <div class="header-actions">${budgetAction}<sj-theme></sj-theme>${accountControls()}</div>
  </header>`;
}

function getOnboardingState(items = budgetItems, txs = transactions) {
  const budgetDone = items.some(item => item.isActive !== false && Number(item.occurrenceAmount) > 0);
  const holdingsDone = txs.length > 0;
  const completedCount = Number(budgetDone) + Number(holdingsDone);
  const totalSteps = 2;
  const progressPercent = Math.round((completedCount / totalSteps) * 100);
  const isComplete = completedCount === totalSteps;
  return { budgetDone, holdingsDone, completedCount, totalSteps, progressPercent, isComplete };
}
function overviewJourneyCard(onboarding = getOnboardingState(), landscape = '') {
  if (onboarding.isComplete) return '';
  const step1Done = onboarding.budgetDone;
  const step2Done = onboarding.holdingsDone;
  const step2ButtonClass = step2Done || !step1Done ? 'secondary' : 'primary';
  return `<section class="journey-card" aria-labelledby="journey-title">
    <div class="journey-header${landscape ? ' overview-scene' : ''}">
      ${landscape}
      <div>
        <h2 id="journey-title">${onboarding.completedCount ? '再完成一步，就能看退休進度' : '開始規劃你的退休生活'}</h2>
        <p>填入生活費和持股，看看股息能支付多少退休開銷。</p>
      </div>
      <div class="journey-progress-wrap">
        <span class="journey-status">已完成 ${onboarding.completedCount}／${onboarding.totalSteps}</span>
        <div class="journey-progress" role="progressbar" aria-label="新手設定進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${onboarding.progressPercent}"><i style="width:${onboarding.progressPercent}%"></i></div>
      </div>
    </div>
    <div class="journey-tasks">
      <article class="journey-task ${step1Done ? 'is-done' : ''}">
        <div class="journey-task-badge" aria-hidden="true">${step1Done ? '✓' : '1'}</div>
        <div class="journey-task-body"><b>新增一筆生活費</b><p>從房租或餐費開始，換算每月預算。</p></div>
        <button class="${step1Done ? 'secondary' : 'primary'}" data-onboarding-action="budget"${step1Done ? '' : ' data-budget-intent="add"'}>${step1Done ? '查看預算明細' : '前往新增生活費 →'}</button>
      </article>
      <article class="journey-task ${step2Done ? 'is-done' : ''}">
        <div class="journey-task-badge" aria-hidden="true">${step2Done ? '✓' : '2'}</div>
        <div class="journey-task-body"><b>加入持股資料</b><p>匯入券商 CSV，或手動新增買進交易。</p></div>
        <button class="${step2ButtonClass}" data-onboarding-action="transactions">${step2Done ? '管理交易紀錄' : '加入持股 →'}</button>
      </article>
    </div>
  </section>`;
}

function onboardingPreview() {
  return `<section class="onboarding-preview" aria-labelledby="onboarding-preview-title">
    <h2 id="onboarding-preview-title">完成設定後，你可以看到</h2>
    <div class="onboarding-preview-items">
      <article>${navIcon('budget')}<b>生活費覆蓋率</b><span>每月股息離生活費目標還差多少</span></article>
      <article>${navIcon('transactions')}<b>持股成本與市值</b><span>比較目前市值與投入金額</span></article>
      <article>${navIcon('stock-comparison')}<b>資產走勢</b><span>追蹤持股市值的長期變化</span></article>
    </div>
  </section>`;
}

function retirementBirthMonthIsConfirmed() {
  return settings.retirementBirthMonthConfirmed===true&&isYearMonth(settings.retirementBirthMonth);
}
function personalStorageLabel() {
  return cloudUser ? '資料會儲存至你的雲端帳號' : '資料只留在這台裝置';
}
function overviewBirthMonthPrompt() {
  return `<section class="overview-birth-card" aria-labelledby="overview-birth-title"><div class="overview-birth-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3"/><path d="M6 20v-2a6 6 0 0 1 12 0v2M5 4h14v16H5z"/></svg></div><div class="overview-birth-copy"><p class="eyebrow">完成退休試算</p><h2 id="overview-birth-title">還差一步，就能算出退休時間</h2><p>請輸入出生年月，系統才能換算目前年齡與預估退休年月。</p></div><form id="overviewBirthMonthForm" class="overview-birth-form" novalidate><label for="overviewBirthMonth">出生年月</label><div><input id="overviewBirthMonth" class="birth-month-input" name="birthMonth" type="month" min="1900-01" max="${currentYearMonth()}" required aria-describedby="overviewBirthHint overviewBirthError"></div><small id="overviewBirthHint">選擇出生年月後會自動開始試算；${personalStorageLabel()}。</small><small id="overviewBirthSaveStatus" role="status">選擇後會自動開始試算。</small><small id="overviewBirthError" class="field-error" role="alert"></small></form></section>`;
}
function overviewCoverage(dividends, incomePending) {
  const target = currentMonthlyTarget();
  const avg = incomePending ? null : dividends.avg;
  const hasGoal = target > 0;
  const { coverage, reached, percent, nearGoal, label } = dividendCoverage(avg, target);
  const pending = !transactions.length ? '待加入持股' : '待同步';
  const period = dividends.elapsedMonths === 1 ? '今年 1 月' : `今年 1 月至 ${dividends.elapsedMonths} 月`;
  const gap = reached ? '每月多出' : '每月還差';
  const difference = coverage === 100 ? '已達標 · 剛好覆蓋每月生活費'
    : `${reached ? '已達標 · ' : ''}${gap} <b>${fmt(Math.abs(target - avg))}</b>`;
  const result = coverage == null ? '' : `<span class="goal-difference">${difference}</span>`;
  return `<section class="blue-goal-card overview-scene${reached ? ' is-reached' : ''}" aria-labelledby="coverage-title">
    ${coverageLandscape(coverage)}
    <div class="blue-goal-main">
      <div class="coverage-heading">
        <h2 id="coverage-title">退休生活費覆蓋率</h2>
        <strong class="blue-goal-value">${label || (hasGoal ? pending : '尚未設定')}</strong>
      </div>
      <p>平均月股息 <b>${fmt(avg)}</b><span>／</span>每月目標 <b>${hasGoal ? fmt(target) : '尚未設定'}</b></p>
      ${coverage == null ? '' : `<div class="blue-progress" role="progressbar" aria-label="退休生活費覆蓋率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${nearGoal ? percent : percent.toFixed(1)}"><i style="width:${percent}%"></i></div>`}
      <div class="goal-summary">${result}<button type="button" data-page="budget">${hasGoal ? '查看生活預算' : '設定生活預算'} <span aria-hidden="true">→</span></button></div>
      <small>${incomePending ? '持股與配息資料齊全後顯示平均月股息' : `依${period}已發放的股息平均計算`}</small>
    </div>
  </section>`;
}

function overviewRetirementTiming(projection) {
  if (projection.targetAge == null) return null;
  const months = Math.max(0, Math.round(projection.yearsToTarget * 12));
  const years = Math.floor(months / 12);
  const duration = [years && `${years} 年`, months % 12 && `${months % 12} 個月`].filter(Boolean).join(' ');
  return {
    now: months === 0,
    duration,
    date: projectionYearMonthLabel(projection.retirementMonth),
  };
}

function overviewRetirementTimeline(projection) {
  const { currentAge, targetAge, lifeExpectancy } = projection;
  const percent = (targetAge - currentAge) / (lifeExpectancy - currentAge) * 100;
  return `<div class="overview-retirement-timeline" style="--retirement-point:${percent}%">
    <div class="overview-retirement-track" aria-hidden="true"><span></span></div>
    <div class="overview-retirement-timeline-labels">
      <span>現在 · ${currentAge} 歲</span><span>試算終點 · ${lifeExpectancy} 歲</span>
    </div>
  </div>`;
}

function overviewRetirementFacts(projection, timing) {
  if (!timing) {
    return [
      ['目前每月投入', projection.monthlyContribution],
      ['每月生活費目標', projection.currentMonthlyExpense],
    ];
  }
  return [
    timing.now
      ? ['退休時預估年股息', projection.projectedAssets * projection.dividendYield]
      : ['退休時預估資產', projection.projectedAssets],
    ['100 歲預估剩餘', projection.assetsAtLifeExpectancy],
  ];
}

function overviewRetirementSnapshot() {
  if (!retirementBirthMonthIsConfirmed()) return overviewBirthMonthPrompt();
  const forecast = dividendForecast();
  if (transactions.length && !forecast.coverageComplete) return dividendCoverageNotice(forecast);
  const projection = calculateRetirementProjection(projectionInput());
  if (!projection.currentMonthlyExpense) return '';

  const timing = overviewRetirementTiming(projection);
  const headline = timing?.now
    ? '現在可退休'
    : timing ? `<span>${projection.targetAge}</span> 歲可退休` : '尚未達標';
  const date = timing?.now
    ? `目前 ${projection.currentAge} 歲，依現有資產與預算試算`
    : timing ? `約 ${timing.date}，還有 ${timing.duration}` : '';
  const facts = overviewRetirementFacts(projection, timing);
  const basis = timing?.now
    ? `目前持股市值 ${fmt(projection.projectedAssets)}，年股息依近 12 個月配息估算。`
    : `依目前持股與每月投入 ${fmt(projection.monthlyContribution)} 推估。`;
  const state = !timing ? ' is-behind' : timing.now ? ' is-ready' : '';

  return `<section class="panel overview-retirement-card${state}" aria-labelledby="overview-retirement-title">
    <div class="overview-retirement-main">
      <div class="overview-retirement-heading">
        <h2 id="overview-retirement-title">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4c5-5 9 4 15 0v10c-6 4-10-5-15 0"/></svg>
          退休時間試算
        </h2>
        ${timing ? '<span class="overview-retirement-status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 10-11"/></svg>預估可支應至 100 歲</span>' : ''}
      </div>
      <div class="overview-retirement-answer"><strong>${headline}</strong></div>
      <p>${date || '依目前條件，100 歲前尚無可退休的時間點。可嘗試提高每月投入或調整生活預算。'}</p>
    </div>
    <dl class="overview-retirement-facts">
      ${facts.map(([label, amount]) => `<div><dt>${label}</dt><dd>${fmt(amount)}</dd></div>`).join('')}
    </dl>
    <div class="overview-retirement-actions">
      <button type="button" class="primary" data-page="retirement-calculator">${timing ? '查看退休試算' : '調整試算條件'} <span aria-hidden="true">→</span></button>
      <details class="overview-assumptions">
        <summary>計算假設 <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></svg></summary>
        ${timing ? overviewRetirementTimeline(projection) : ''}
        <p class="overview-retirement-assumptions">${basis}年化報酬率 ${(projection.annualReturnRate * 100).toFixed(1)}%，通膨率 ${(projection.inflationRate * 100).toFixed(1)}%。退休後優先以股息支付生活費，不足時依設定賣股，提領率上限 ${(projection.withdrawalRate * 100).toFixed(1)}%。${timing ? '剩餘資產已扣除生活費提領。' : ''}試算僅供規劃參考。</p>
        <button type="button" class="secondary" data-page="budget">查看生活預算</button>
      </details>
    </div>
  </section>`;
}
function overviewAmount(value) {
  return value == null ? '—' : `${money.format(Math.round(value))} <span>元</span>`;
}

function overviewMetrics(m, { currentYear, yearRows, incomePending }) {
  const syncSummary=marketSyncSummary(),priceCount=m.holdings.filter(item=>item.last).length,allPrices=Boolean(m.holdings.length)&&priceCount===m.holdings.length;
  const paidThisYear=yearRows.filter(row=>!isUpcomingDividend(row)).reduce((sum,row)=>sum+row.amount,0);
  const upcomingThisYear=yearRows.filter(isUpcomingDividend).reduce((sum,row)=>sum+row.amount,0);
  const marketChange=allPrices&&m.external > 0 ? m.market-m.external : null;
  const marketChangeRate=marketChange == null ? null : marketChange/m.external*100;
  const marketValueLabel=allPrices?'目前持股市值':priceCount?'估算持股市值':'持股成本';
  const marketChangeLabel=!priceCount?'尚無收盤價；同步後顯示市值':!allPrices?`${priceCount}/${m.holdings.length} 檔使用收盤價，其餘暫以成本估算`:marketChange==null?'尚無外部投入可比較':`投入成果 ${marketChange>=0?'+':'−'}${fmt(Math.abs(marketChange))}（${fmtReturnPercent(marketChangeRate)}）`;
  const marketValueHint=allPrices?`採用截至 ${escapeHtml(syncSummary.latestDate||'最近交易日')} 的收盤價`:priceCount?'此為混合收盤價與成本的估算值':'目前只顯示交易取得成本，不代表市場價值';
  const incomeHint = transactions.length ? '待補齊配息資料' : '待加入持股';
  return `<section class="blue-kpis" aria-label="投資摘要">
    <article>
      <h2>${navIcon('transactions')}${marketValueLabel}</h2>
      <strong>${overviewAmount(m.market)}</strong>
      <small class="market-change ${marketChange == null ? '' : marketChange >= 0 ? 'positive' : 'negative'}">${marketChangeLabel}</small>
      <small>${marketValueHint}</small>
    </article>
    <article>
      <h2>${navIcon('dividends')}${currentYear} 年已入帳股息</h2>
      <strong>${overviewAmount(incomePending ? null : paidThisYear)}</strong>
      <small>${incomePending ? incomeHint : '不含尚未發放項目'}</small>
    </article>
    <article>
      <h2>${navIcon('upcoming')}${currentYear} 年預計再入帳</h2>
      <strong>${overviewAmount(incomePending ? null : upcomingThisYear)}</strong>
      <small>${incomePending ? incomeHint : '已公告、尚未發放'}</small>
    </article>
  </section>`;
}

function currentYearDividends(dividends) {
  const currentYear = String(taipeiClock().year);
  const yearRows = dividends.rows.filter(row => row.basis.startsWith(currentYear));
  const incomePending = !transactions.length || (!yearRows.length && !dividendForecast().coverageComplete);
  return { currentYear, yearRows, incomePending };
}

function overviewSummary(m) {
  const { currentYear, yearRows, incomePending } = currentYearDividends(m.div);
  return `${overviewCoverage(m.div, incomePending)}
    ${overviewMetrics(m, { currentYear, yearRows, incomePending })}`;
}

function blueDashboardOverview(m) {
  const onboarding = getOnboardingState();
  const firstVisit = !onboarding.budgetDone && !onboarding.holdingsDone;
  const journey = overviewJourneyCard(onboarding, firstVisit ? coverageLandscape(null) : '');
  if (firstVisit) return `${journey}${onboardingPreview()}`;

  const snapshot = onboarding.isComplete ? overviewRetirementSnapshot() : '';
  const chart = transactions.length ? `<section class="panel asset-trend-panel" aria-labelledby="asset-trend-title">
    <div class="panel-title trend-heading"><h2 id="asset-trend-title">資產走勢</h2></div>
    <div id="trendChartMount">${trendChart()}</div>
  </section>` : emptyState();
  return `${journey}<div class="overview-sections">
    <div class="overview-highlights${snapshot ? ' has-plan' : ''}">
      ${snapshot}
      <div class="overview-summary">${overviewSummary(m)}</div>
    </div>
    ${chart}
  </div>`;
}
function projectionInput(overrides = {}) {
  const m=metrics();
  const forecast=dividendForecast();
  return {
    currentMonth:currentYearMonth(),
    birthMonth:settings.retirementBirthMonth || inferBirthMonth(settings.retirementCurrentAge,currentYearMonth()),
    currentAge:settings.retirementCurrentAge,
    autoRetirementAge:true,
    currentAssets:m.market,
    annualDividendIncome:forecast.annual,
    dividendYield:forecast.yield,
    currentMonthlyExpense:currentMonthlyTarget(),
    budgetPlan:budgetPlan(),
    budgetItems,
    otherMonthlyIncome:settings.retirementOtherMonthlyIncome,
    monthlyContribution:projectionMonthlyContribution(),
    annualReturnRate:Number(settings.retirementAnnualReturnRate)/100,
    inflationRate:Number(settings.retirementInflationRate)/100,
    withdrawalRate:Number(settings.retirementWithdrawalRate)/100,
    ...overrides,
  };
}
function projectionYearMonthLabel(value) { const [year,month]=String(value||'').split('-');return year&&month?`${year} 年 ${Number(month)} 月`:'—'; }
function projectionComparison(projection, original) {
  if (!original) return '';
  const previous = original.targetAge;
  const next = projection.targetAge;
  const sameBirth = original.birthMonth === projection.birthMonth;
  const difference = next - previous;
  let change = '退休年齡不變';
  if (!sameBirth) change = '出生年月不同，分開試算';
  else if (next == null) change = '情境尚未達標';
  else if (previous == null) change = '情境可達標';
  else if (difference) change = `${difference > 0 ? '延後' : '提早'} ${Math.abs(difference)} 年`;
  return `<div class="projection-comparison">
    <b>情境試算</b><span>原計畫${previous == null ? '未達標' : ` ${previous} 歲退休`}</span><em>${change}</em>
  </div>`;
}

function retirementProjectionResult(projection, original = null) {
  const forecast=dividendForecast();
  if(transactions.length && !forecast.coverageComplete)return dividendCoverageNotice(forecast);
  if (!projection.currentMonthlyExpense) return `<section class="panel projection-needs-data"><p class="eyebrow">還差一項資料</p><h2>先建立退休生活預算</h2><p>完成至少一筆生活支出後，才能計算通膨後生活費、退休目標資產與達標年齡。</p><button class="primary" type="button" data-page="budget">前往生活預算</button></section>`;
  const timing = overviewRetirementTiming(projection);
  const cap = (projection.withdrawalRate * 100).toFixed(1) + '%';
  const facts = timing ? [
    ['退休時預估資產', fmt(projection.projectedAssets)],
    ['退休時預估年股息', fmt(projection.projectedAssets * projection.dividendYield)],
    ['100 歲預估剩餘資產', fmt(projection.assetsAtLifeExpectancy)],
  ] : [
    ['目前可投資資產', fmt(projection.currentAssets)],
    ['每月生活費目標', fmt(projection.currentMonthlyExpense)],
    ['預計每月投入', fmt(projection.monthlyContribution)],
  ];
  const headline = !timing ? '100 歲前尚未達標' : timing.now ? '現在可退休' : `${projection.targetAge} 歲`;
  return `<section tabindex="-1" class="panel projection-hero ${timing ? 'is-on-time' : 'is-behind'}" aria-live="polite">
    <div class="projection-answer">
      ${coverageLandscape(timing ? 100 : null, { decorative:true })}
      <div class="overview-retirement-heading">
        <h2>${original ? '情境退休年齡' : '最早可退休年齡'}</h2>
        ${timing ? '<span class="overview-retirement-status">可支應至 100 歲</span>' : ''}
      </div>
      <div class="projection-headline"><strong>${headline}</strong>${timing && !timing.now ? '可退休' : ''}</div>
      ${timing ? `<p>${timing.date}${timing.now ? '' : ` · 距今 ${timing.duration}`}</p>`
        : '<p>目前的股息、其他收入及賣股提領額仍不足以支付生活費。可調整投入或支出。</p>'}
    </div>
    <dl class="projection-kpis">
      ${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}
    </dl>
    ${projectionComparison(projection, original)}
  </section>
  <section class="panel projection-chart-panel">
    ${projectionChart(projection, original)}
    <details class="projection-timing">
      <summary>提領率上限 ${cap}${timing ? ' · 查看退休時間軸' : ' · 查看提領方式'}</summary>
      ${timing ? overviewRetirementTimeline(projection) : ''}
      <p class="projection-rule">退休後先用股息與其他收入支付生活費，不足時才在提領上限內賣股。${timing ? '100 歲剩餘資產已扣除賣股提領。' : '尚未達標，圖表僅顯示累積資產階段。'}</p>
    </details>
  </section>`;
}
function retirementBirthMonthRequiredResult() {
  return `<section class="panel projection-needs-data projection-needs-birth"><p class="eyebrow">先確認個人資料</p><h2>輸入出生年月後開始試算</h2><p>我們只需要年月來換算目前年齡與退休年月，不需要完整生日。${personalStorageLabel()}。</p></section>`;
}
function dividendCoverageNotice(forecast) {
  return `<section class="panel projection-needs-data" role="status"><p class="eyebrow">配息資料待補齊</p><h2>完成市場同步後顯示退休試算</h2><p>${escapeHtml(forecast.incompleteSymbols.join('、'))} 的近一年配息或分割資料尚未完整。資料不足不代表沒有配息，補齊後才能估算退休時間。</p><button class="primary" type="button" data-page="market-data">查看並同步市場資料</button></section>`;
}
function projectionSources(projection) {
  const forecast = dividendForecast();
  const assetSource = transactions.length ? '依持股市值計算，缺少報價時以成本估算。' : '尚未有持股資料，目前以 0 元試算。';
  return `<section class="panel projection-sources" aria-label="試算依據">
    <h2>試算依據</h2>
    <div class="projection-source-grid">
      <article>
        <span>目前可投資資產</span>
        <strong id="projectionAssetAmount">${fmt(projection.currentAssets)}</strong>
        <small>${assetSource}</small>
        <button type="button" data-page="transactions">查看持股與交易 →</button>
      </article>
      <article>
        <span>近 12 個月預估年股息</span>
        <strong id="projectionDividendAmount">${forecast.coverageComplete ? fmt(forecast.annual) : '資料待補齊'}</strong>
        <small id="projectionDividendHint">${projectionDividendHint(forecast)}</small>
        <button type="button" data-page="dividends">查看股息現金流 →</button>
      </article>
      <article>
        <span>目前月生活費目標</span>
        <strong>${projection.currentMonthlyExpense ? fmt(projection.currentMonthlyExpense) : '尚未設定'}</strong>
        <small>依生活預算各項金額的基準月換算為本月幣值。</small>
        <button type="button" data-page="budget">查看生活預算 →</button>
      </article>
    </div>
  </section>`;
}

function projectionDividendHint(forecast) {
  return forecast.coverageComplete
    ? `依目前持股換算，殖利率約 ${(forecast.yield * 100).toFixed(1)}%。`
    : '近一年配息或分割資料尚未完整，請同步市場資料。';
}

function retirementCalculatorPage() {
  const projection = calculateRetirementProjection(projectionInput());
  const birthMonthConfirmed = retirementBirthMonthIsConfirmed();
  return `<form id="retirementProjectionForm" class="projection-page" novalidate>
    <div class="projection-profile">
      <label for="projectionBirth">出生年月</label>
      <input id="projectionBirth" class="birth-month-input" name="birthMonth" type="month" min="1900-01" max="${currentYearMonth()}" value="${birthMonthConfirmed?projection.birthMonth:''}" required aria-describedby="birthMonthHint">
      <small id="birthMonthHint">${birthMonthConfirmed ? `目前 ${projection.currentAge} 歲` : '選擇出生年月後會自動開始試算。'}</small>
      <span class="projection-auto-save" id="projectionSaveStatus" role="status">修改後自動儲存</span>
    </div>
    <div id="retirementProjectionResult">
      ${birthMonthConfirmed?retirementProjectionResult(projection):retirementBirthMonthRequiredResult()}
    </div>
    <section class="panel projection-form" aria-label="試算條件">
      <div class="projection-modes">
        <div role="group" aria-label="試算模式">
          <button type="button" data-projection-mode="plan" aria-pressed="true">${navIcon('budget')}我的退休計畫</button>
          <button type="button" data-projection-mode="trial" aria-pressed="false">${navIcon('retirement-calculator')}情境試算</button>
        </div>
        <div class="projection-mode-status">
          <span class="projection-mode-note"></span>
          <button type="button" class="projection-link" data-reset-scenario hidden>還原原計畫</button>
        </div>
      </div>
      <div class="projection-form-grid projection-primary">
        ${projectionControl('monthlyContribution', '預計每月投入（元）', projection.monthlyContribution)}
        ${projectionControl('monthlyExpense', '每月生活費（元）', projection.currentMonthlyExpense ? Math.round(projection.currentMonthlyExpense) : '')}
        ${projectionControl('annualReturnRate', '年化總報酬率（%）', settings.retirementAnnualReturnRate, { max:20, range:20, step:.1 })}
      </div>
      <div class="projection-income">
        <label for="projectionOtherIncome">退休時其他月收入（元）</label>
        <input id="projectionOtherIncome" name="otherMonthlyIncome" type="number" min="0" max="10000000" step="1000" value="${projection.otherMonthlyIncome}" required>
        <small>例如年金或租金，退休後固定，不隨通膨增加。</small>
      </div>
      <details class="projection-assumptions">
        <summary>進階假設</summary>
        <div class="projection-form-grid">
          ${projectionControl('withdrawalRate', '賣股提領率上限（%）', settings.retirementWithdrawalRate, {
            max:10, range:10, step:.1, hint:'股息與其他收入不足時，每年最多可賣出的資產比例。預設 0%，不賣股。'
          })}
          <div class="projection-shared-rate">
            <b>年通膨率</b><strong>${escapeHtml(settings.retirementInflationRate)}%</strong>
            <small>沿用退休生活預算</small>
            <button type="button" id="adjustBudgetInflation">前往調整</button>
          </div>
        </div>
      </details>
      <button type="button" class="secondary projection-jump">回到試算結果 ↑</button>
    </section>
    ${projectionSources(projection)}
    <p class="projection-disclaimer">股息依目前持股近 12 個月配息推估。試算至 100 歲，未計入稅費及市場波動，結果僅供規劃參考。</p>
  </form>`;
}
function gainMilestoneInterval() {
  return normaliseGainMilestoneInterval(settings.gainMilestoneInterval);
}
function trendTooltipEventLimit() {
  return normaliseTrendTooltipEventLimit(settings.trendTooltipEventLimit);
}
function trendChart() { return overviewTrend.render(); }
function bindTrendInteractions() { overviewTrend.bind(); }
function repaintTrend() { overviewTrend.repaint(); }

function holdingTrendSummary(selected) {
  const stockSymbol = selected[0].symbol;
  const asOfDate = today();
  const cache = cacheFor(stockSymbol);
  const currentRows = selected.filter(row => row.date <= asOfDate);
  const totalCost = currentRows.reduce((sum, row) => sum + cost(row), 0);
  const quantity = currentRows.reduce((sum, row) => sum + splitAdjustedQuantity(row, cache?.splits, asOfDate), 0);
  const price = lastPrice(stockSymbol);
  const market = price ? quantity * Number(price.close) : totalCost;
  const result = market - totalCost;
  const returnClass = returnTone(price ? result : null);
  return '<div class="holding-trend-summary">'
    + '<div><span>取得成本</span><strong>' + fmt(totalCost) + '</strong></div>'
    + '<div><span>目前市值' + (!price ? '（成本估算）' : '') + '</span><strong>' + fmt(market) + '</strong></div>'
    + '<div class="holding-trend-return"><span>帳面損益</span><strong class="' + returnClass + '">' + (!price ? '資料不足' : fmtSignedMoney(result)) + '</strong><small class="' + returnClass + '">' + (price ? fmtReturnPercentDetail(totalCost ? result / totalCost * 100 : null) : '') + '</small></div></div>'
    + (price ? '<p class="holding-trend-as-of">最新報價：' + escapeHtml(price.date) + '</p>' : '')
    + (!splitCoverageComplete(cache, marketTargetDate())
      ? '<p class="holding-trend-warning" role="status">分割資料尚未完整確認，股數與損益暫供參考；請同步市場資料。</p>' : '');
}
function disposeHoldingTrend(restoreFocus) {
  if (!holdingTrend) return;
  holdingsNeedRefresh = false;
  holdingTrend.dispose();
  holdingTrend = null;
  refreshHoldingTrend = null;
  clearDialogFocus({ restoreFocus });
  document.querySelector('#holdingTrendBackdrop')?.remove();
}
function closeHoldingTrend() {
  const refresh = holdingsNeedRefresh;
  disposeHoldingTrend(true);
  if (refresh && page === 'transactions') render();
}
function openHoldingTrend(trigger) {
  disposeHoldingTrend(false);
  const transactionId = trigger.dataset.trendTransaction;
  const symbol = trigger.dataset.trendSymbol;
  const selected = transactionId
    ? transactions.filter(row => recordKey(row.id) === transactionId)
    : transactionsBySymbol(transactions).get(symbol)?.rows || [];
  if (!selected.length) return;
  const stockSymbol = selected[0].symbol;
  const name = cacheFor(stockSymbol)?.name || '';
  const title = stockSymbol + (name ? ' · ' + name : '') + (transactionId ? ' 單筆交易走勢' : ' 持股走勢');
  const note = transactionId
    ? selected[0].date + ' · ' + (ACQUISITIONS[selected[0].acquisitionType] || '持股') + ' · 原始 ' + fmtShares(selected[0].quantity) + ' 股；後續其他交易不計入此曲線。'
    : '納入這檔股票的全部 ' + selected.length + ' 筆交易。';
  const backdrop = document.createElement('div');
  backdrop.id = 'holdingTrendBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = '<section class="holding-trend-modal panel" role="dialog" aria-modal="true" aria-labelledby="holdingTrendTitle">'
    + '<div class="modal-header"><h2 id="holdingTrendTitle">' + escapeHtml(title) + '</h2><button type="button" class="modal-close" data-close-holding-trend aria-label="關閉走勢">×</button></div>'
    + '<div class="holding-trend-body"><p class="holding-trend-context">' + escapeHtml(note) + '</p><div id="holdingTrendSummary"></div>'
    + '<div class="holding-trend-legend" aria-label="圖例"><span><i aria-hidden="true"></i>持有市值</span><span><i class="is-cost" aria-hidden="true"></i>取得成本</span></div>'
    + '<div id="holdingTrendMount"></div>'
    + '<details class="holding-trend-method"><summary>計算方式與資料說明</summary><p>現金股息不計入帳面損益；單筆不自動歸入後續再投入或配股。股數與價格依已知分割／反分割及面額變更調整，原始交易保留；請勿再以「配股」重複補入分割股數。反分割零股採等值估算，未計現金結算。缺少價格時以取得成本估算。</p></details></div></section>';
  root.append(backdrop);
  holdingTrend = createAssetTrendChart({
    getTransactions:() => selected, getMarketCaches:() => marketCaches,
    getSettings:() => settings, getDate:today,
    getMount:() => document.querySelector('#holdingTrendMount'),
    prefix:'holding-', showCost:true,
  });
  const mount = document.querySelector('#holdingTrendMount');
  mount.innerHTML = holdingTrend.render();
  holdingTrend.bind();
  refreshHoldingTrend = () => {
    const summary = document.querySelector('#holdingTrendSummary');
    if (summary) summary.innerHTML = holdingTrendSummary(selected);
    holdingTrend.repaint();
  };
  document.querySelector('#holdingTrendSummary').innerHTML = holdingTrendSummary(selected);
  backdrop.querySelector('[data-close-holding-trend]').addEventListener('click', closeHoldingTrend);
  backdrop.addEventListener('click', event => {
    if (event.target === backdrop) closeHoldingTrend();
  });
  bindDialogFocus(backdrop.querySelector('[role="dialog"]'), {
    onClose:closeHoldingTrend, initialFocus:'[data-close-holding-trend]',
    returnFocus:() => {
      const buttons = document.querySelectorAll('[data-trend-symbol], [data-trend-transaction]');
      const target = trigger.isConnected ? trigger : [...buttons].find(button => transactionId
        ? button.dataset.trendTransaction === transactionId : button.dataset.trendSymbol === symbol);
      target?.focus({ preventScroll:true });
    },
  });
}

function emptyState() { return `<section class="empty"><div class="empty-icon" aria-hidden="true"></div><p class="eyebrow">從第一筆紀錄開始</p><h2>建立你的退休現金流地圖</h2><p>匯入 CSV 交易紀錄後，系統會在此瀏覽器計算持股、成本與退休進度。</p><div><button class="primary" id="emptyImport">匯入 CSV</button><a class="secondary download-link" href="./my-stock-transactions.csv" download="my-stock-transactions.csv">下載持股範例</a></div><small>範例含 11 筆交易，支援自行買進、定期定額、股息再投入與配股</small></section>`; }
function transactionGroups() {
  const { metrics, pricesBySymbol } = portfolioSnapshot();
  const holdings = new Map(metrics.holdings.map(holding => [holding.symbol, holding]));
  // Include future-only groups so their planned purchases can still be edited.
  return [...transactionsBySymbol(transactions)].map(([symbol, {rows}]) => {
    const holding = holdings.get(symbol);
    return {
      symbol, rows, quantity:holding?.qty ?? 0, totalCost:holding?.acquisition ?? 0,
      averageCost:holding?.avg ?? null, latest:Object.hasOwn(pricesBySymbol, symbol) ? pricesBySymbol[symbol] : null,
    };
  });
}
function transactionReturn(transaction, latest = lastPrice(transaction.symbol),
  quantity = splitAdjustedQuantity(transaction, cacheFor(transaction.symbol)?.splits, today())) {
  if (!latest) return { amount:null, percent:null };
  return calculateUnrealizedReturn({ quantity, cost:cost(transaction), currentPrice:latest.close });
}
function fmtReturnPercent(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}
function fmtReturnPercentDetail(value) {
  return value == null || !Number.isFinite(value) ? '—' : `（${fmtReturnPercent(value)}）`;
}
function groupReturn(group) {
  const { latest } = group;
  if (!latest) return { amount:null, percent:null };
  return calculateUnrealizedReturn({ quantity:group.quantity, cost:group.totalCost, currentPrice:latest.close });
}
function transactionUndoNotice() {
  if (!transactionUndoRows.length) return '';
  const [first] = transactionUndoRows;
  const label = transactionUndoRows.length === 1 ? `已刪除 ${escapeHtml(first.symbol)} 的交易紀錄` : `已刪除 ${escapeHtml(first.symbol)} 群組的 ${money.format(transactionUndoRows.length)} 筆交易紀錄`;
  return `<section class="budget-undo" role="status">${label}<button id="undoTransactionDelete">復原</button></section>`;
}
function returnTone(amount) {
  if (amount == null || amount === 0) return '';
  return amount > 0 ? 'positive' : 'negative';
}

function holdingName(symbol) {
  const cache = cacheFor(symbol);
  return cache?.name || cache?.stockName || '';
}

const readHoldingAllocation = memoizeLatest(holdingAllocation);
function holdingsSummary(allocation = readHoldingAllocation(metrics())) {
  const { holdings, market, acquisition } = metrics();
  const { priced } = allocation;
  const complete = holdings.length > 0 && priced === holdings.length;
  const gain = complete ? market - acquisition : null;
  const change = returnTone(gain);
  const priceHint = !priced ? '待同步收盤價'
    : complete ? '依各檔最新收盤價計算' : `${holdings.length - priced} 檔缺少報價，暫以成本估算`;
  const gainHint = !complete ? '報價齊全後顯示' : acquisition > 0 ? fmtReturnPercent(gain / acquisition * 100) : '成本為零，無法計算報酬率';
  return `<section class="holdings-summary" aria-label="持股摘要">
    <section class="panel holdings-balance">
      <h2>${navIcon('transactions')}${!complete && priced ? '估算持股市值' : '目前持股市值'}</h2>
      <strong>${priced ? money.format(market)+' <span>元</span>' : '—'}</strong>
      <small>${priceHint}</small>
      <div class="holdings-totals">
        <div><h3>累積成本</h3><strong>${fmt(acquisition)}</strong><small>含手續費與再投入</small></div>
        <div><h3>未實現損益</h3><strong class="${change}">${fmtSignedMoney(gain)}</strong><small class="${change}">${gainHint}</small></div>
      </div>
    </section>
    ${allocationPanel(allocation, holdingName)}
  </section>`;
}

function transactionActions(empty) {
  return `<div class="transaction-page-actions">
    <button type="button" class="primary" data-add-transaction><span aria-hidden="true">＋</span> ${empty ? '新增第一筆交易' : '新增交易'}</button>
    <button type="button" class="secondary" data-transaction-import>匯入 CSV</button>
    <button type="button" class="secondary" id="aiImportGuide">請 AI 整理</button>
  </div>`;
}

function transactionRows(rows, latest, splits, asOfDate) {
  return [...rows].sort((a, b) => b.date.localeCompare(a.date))
    .map(row => transactionRow(row, latest, splitAdjustedQuantity(row, splits, asOfDate))).join('');
}

function transactionRow(t, latest, adjusted) {
  const rowReturn = transactionReturn(t, latest, adjusted);
  const returnClass = returnTone(rowReturn.amount);
  const acquisition = escapeHtml(ACQUISITIONS[t.acquisitionType] || '持股');
  const label = `${escapeHtml(t.symbol)} 的${acquisition}紀錄`;
  const id = escapeHtml(recordKey(t.id));
  return `<tr>
    <td>${escapeHtml(t.date)}</td>
    <td><span class="tag">${acquisition}</span></td>
    <td data-label="股數">${money.format(t.quantity)}${adjusted !== Number(t.quantity) ? `<small class="split-row-note">調整後 ${fmtShares(adjusted)} 股</small>` : ''}</td>
    <td data-label="成交價">${t.price == null ? '—' : fmtPerShare(t.price)}</td>
    <td data-label="手續費">${Number(t.fee) ? fmt(t.fee) : '—'}</td>
    <td data-label="成本">${fmt(cost(t))}</td>
    <td data-label="未實現損益" class="return-value ${returnClass}">
      <b>${fmtSignedMoney(rowReturn.amount)}</b><small>${fmtReturnPercentDetail(rowReturn.percent)}</small>
    </td>
    <td><div class="row-actions">
      <button type="button" class="secondary" data-trend-transaction="${id}" aria-label="查看 ${label}走勢">走勢</button>
      <button type="button" class="icon-btn edit" data-edit-transaction="${id}" aria-label="編輯 ${label}" title="編輯交易">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.2-1 10.9-10.9a2.1 2.1 0 0 0-3-3L5.2 16 4 20Z"/><path d="m14.8 6.3 3 3"/></svg>
      </button>
      <button type="button" class="icon-btn delete" data-id="${id}" aria-label="刪除 ${label}" title="刪除交易">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>
      </button>
    </div></td>
  </tr>`;
}

function holdingGroup(group, open, entry) {
  const symbol = escapeHtml(group.symbol);
  const name = holdingName(group.symbol);
  const { latest } = group;
  const unrealized = groupReturn(group);
  const change = returnTone(unrealized.amount);
  const adjusted = latest?.rawClose != null && Number(latest.rawClose) !== Number(latest.close);
  const quote = latest ? `${escapeHtml(latest.date)} 收盤${adjusted ? ' · 分割換算' : ''}` : '等待價格資料';
  const marketValue = entry && (latest || entry.weight != null) ? fmt(entry.value) : '—';
  const weight = entry?.weight != null
    ? `<small class="group-weight"><i aria-hidden="true"><i style="width:${entry.weight}%"></i></i>${entry.label}</small>` : '';
  return `<details class="transaction-group allocation-${entry?.rank ?? 4}" data-holding="${symbol}" ${open ? 'open' : ''}>
    <summary>
      <span class="group-symbol"><i class="allocation-dot" aria-hidden="true"></i><span><b>${symbol}</b><span class="group-count">${group.rows.length} 筆</span></span>${name ? `<small>${escapeHtml(name)}</small>` : ''}</span>
      <span class="group-metric group-latest">
        <b><span class="group-label">收盤 </span>${latest ? fmtPerShare(latest.close) : '待同步'}</b>
        <small>平均 ${fmtAverageCost(group.averageCost)}</small>
      </span>
      <span class="group-metric group-cost">
        <b><span class="group-label">持有 </span>${fmtShares(group.quantity)} 股</b>
        <small><span class="group-label">成本 </span>${fmt(group.totalCost)}</small>
      </span>
      <span class="group-metric group-market-value">
        <b><span class="group-label">持股市值 </span>${entry?.estimated && entry.weight != null ? '估 ' : ''}${marketValue}</b>
        ${weight}
      </span>
      <span class="group-metric group-return"><span class="group-label">未實現損益 </span>
        <b class="return-amount ${change}">${fmtSignedMoney(unrealized.amount)}</b>
        <small class="return-percent ${change}">${fmtReturnPercentDetail(unrealized.percent)}</small>
      </span>
      <span class="group-arrow"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span>
    </summary>
    <p class="group-quote">${quote}${entry?.estimated && entry.weight != null ? ' · 市值與占比暫以成本估算' : ''}</p>
    <div class="group-actions">
      <h3>${symbol} 交易紀錄<span>共 ${money.format(group.rows.length)} 筆</span></h3>
      <button type="button" class="secondary" data-trend-symbol="${symbol}">查看持股走勢</button>
      <button type="button" class="danger group-delete" data-delete-group="${symbol}" data-group-count="${group.rows.length}"
        aria-label="刪除 ${symbol} 群組的全部 ${group.rows.length} 筆交易">刪除整個群組</button>
    </div>
    <div class="group-table-wrap">
      <table aria-label="${symbol} 交易紀錄">
        <thead><tr><th>日期</th><th>取得方式</th><th>股數</th><th>成交價</th><th>手續費</th><th>成本</th><th>未實現損益</th><th>操作</th></tr></thead>
        <tbody>${open ? transactionRows(group.rows, latest, cacheFor(group.symbol)?.splits, today()) : ''}</tbody>
      </table>
    </div>
  </details>`;
}

function compareHoldings(a, b, allocation) {
  const diff = (allocation.bySymbol.get(a)?.value ?? 0) - (allocation.bySymbol.get(b)?.value ?? 0);
  return (holdingsAscending ? diff : -diff) || a.localeCompare(b);
}

function holdingsSortLabel(label) {
  return label + '排序，目前由' + (holdingsAscending ? '小到大' : '大到小');
}

function transactionsPage() {
  const allocation = readHoldingAllocation(metrics());
  const sortLabel = allocation.priced ? '市值' : '成本';
  const groups = transactionGroups().sort((a, b) => compareHoldings(a.symbol, b.symbol, allocation));
  const expanded = new Set([...document.querySelectorAll('.transaction-group[open]')].map(el => el.dataset.holding));
  const help = `<p class="transaction-import-help">可先請 AI 整理成標準 CSV，再匯入。${personalStorageLabel()}。
    <a href="./my-stock-transactions.csv" download="my-stock-transactions.csv">下載持股範例</a></p>`;
  return `<div class="transactions-page">
    ${transactionUndoNotice()}
    ${contextualStepBanner('transactions')}
    ${groups.length ? `${holdingsSummary(allocation)}
      <section class="panel transactions-panel" aria-labelledby="holdings-title">
        <div class="panel-title">
          <div><h2 id="holdings-title">持股明細</h2><p>${groups.length} 檔持股 · ${money.format(transactions.length)} 筆交易，展開查看紀錄</p></div>
          ${transactionActions(false)}
        </div>
        <div class="holdings-columns">
          <span>標的</span><span>收盤／均價</span><span>股數／成本</span>
          <button type="button" data-sort-holdings aria-label="${holdingsSortLabel(sortLabel)}">${sortLabel}${allocation.available ? '<span>／占比</span>' : ''} <b data-sort-arrow>${holdingsAscending ? '↑' : '↓'}</b></button>
          <span>未實現損益</span>
        </div>
        <div class="transaction-groups">${groups.map(group =>
          holdingGroup(group, expanded.has(group.symbol), allocation.bySymbol.get(group.symbol))
        ).join('')}</div>
        <p class="holdings-note">股數與損益已依已知分割調整，明細保留原始交易。反分割零股以等值股數估算，未計入零股現金結算。</p>
        ${help}
      </section>` : `
      <section class="panel transactions-panel holdings-empty">
        <div class="empty-icon" aria-hidden="true"></div>
        <h2>尚未有交易紀錄</h2>
        <p>新增一筆交易或匯入券商紀錄，就能查看持股、成本與損益。</p>
        ${transactionActions(true)}
        ${help}
      </section>`}
  </div>`;
}

function transactionModal() {
  if (!transactionModalOpen) return '';
  const transaction=transactions.find(row => recordKey(row.id) === transactionEditId),isEditing=Boolean(transaction),selectedType=transaction?.acquisitionType||'MANUAL_BUY';
  return `<div class="modal-backdrop" id="transactionModalBackdrop"><section class="transaction-modal" role="dialog" aria-modal="true" aria-labelledby="transactionModalTitle"><div class="modal-header"><div><p class="eyebrow">${isEditing?'編輯紀錄':'手動新增'}</p><h2 id="transactionModalTitle">${isEditing?'編輯交易紀錄':'新增交易紀錄'}</h2></div><button class="modal-close" id="closeTransactionModal" aria-label="關閉">×</button></div><form id="transactionForm" novalidate><div class="form-error" id="transactionFormError" role="alert" tabindex="-1" hidden></div><div class="transaction-form-grid"><label>交易日期<input id="transactionDate" name="date" type="date" value="${escapeHtml(transaction?.date||today())}" required /></label><div class="transaction-field stock-combobox-field"><label for="transactionSymbol">股票代號或名稱</label><div class="stock-combobox"><input id="transactionSymbol" name="symbol" type="text" autocomplete="off" placeholder="例如：0050 或 元大台灣50" maxlength="30" value="${escapeHtml(transaction?.symbol||'')}" role="combobox" aria-autocomplete="list" aria-controls="transactionStockSuggestions" aria-expanded="false" aria-describedby="transactionStockHelp" required autofocus /><div class="stock-suggestions" id="transactionStockSuggestions" role="listbox" aria-label="符合的台灣股票" hidden></div></div><small id="transactionStockHelp" class="field-help">可輸入中文名稱或股票代號搜尋。</small></div><label>取得方式<select name="acquisitionType" id="transactionType">${Object.entries(ACQUISITIONS).map(([key,label])=>`<option value="${key}" ${key===selectedType?'selected':''}>${label}</option>`).join('')}</select></label><label>股數<input id="transactionQuantity" name="quantity" type="number" min="1" step="1" placeholder="例如：1000" value="${transaction?.quantity??''}" required /></label><label>成交價（元／股）<input name="price" id="transactionPrice" type="number" min="0" step="any" placeholder="例如：20.50" value="${transaction?.price??''}" required /></label><label>手續費（元）<input id="transactionFee" name="fee" type="number" min="0" step="any" value="${transaction?.fee??0}" required /></label></div><div class="transaction-cost-preview" role="status" aria-live="polite" aria-atomic="true"><div><span>預估總成本</span><strong id="transactionCostPreview">請填寫至少 1 股的股數與成交價</strong></div><small id="transactionCostFormula">股數 × 成交價 ＋ 手續費</small></div><div class="modal-actions"><button type="button" class="secondary" id="cancelTransaction">取消</button><button type="submit" class="primary" id="saveTransaction">${isEditing?'儲存變更':'儲存交易'}</button></div></form></section></div>`;
}
function aiImportPrompt() {
  return `請將我提供的台灣股票交易資料整理為可匯入的 CSV。

請只輸出 CSV 檔案，不要 Markdown、說明或程式碼區塊。

第一列欄位必須完全是：
date,acquisition_type,symbol,quantity,price,fee

整理規則：

1. 日期
- 日期統一使用 YYYY-MM-DD。
- 如果原始資料缺少完整日期，不要自行猜測，該筆紀錄排除。

2. acquisition_type
只能使用以下四種：
MANUAL_BUY
RECURRING_INVESTMENT
DIVIDEND_REINVESTMENT
STOCK_DIVIDEND

3. 交易類型判斷方式
請依照以下優先順序判斷：

A. STOCK_DIVIDEND
- 如果該筆股票的成交單價為 0，視為配股／股票股利。
- acquisition_type 填 STOCK_DIVIDEND。
- price 欄位留空。
- fee 填 0。

B. MANUAL_BUY
- 如果 quantity 為台股整股交易，例如 1000 股、2000 股、3000 股、5000 股、10000 股等 1000 股的整數倍，通常視為我自己手動買進。
- acquisition_type 填 MANUAL_BUY。
- 手續費依正常台股買進手續費計算：
成交金額 = quantity × price
fee = 成交金額 × 0.1425%
- 手續費四捨五入為整數。
- 如果原始資料有明確實際手續費，則優先使用原始資料。

C. RECURRING_INVESTMENT
- 如果不是 1000 股整數倍，且 quantity × price 的投入金額約為新台幣 10000 元，視為定期定額。
- 判斷時以「接近 10000 元」為主要依據，不需要剛好等於 10000 元，因股價波動可能使成交金額略低或略高。
- acquisition_type 填 RECURRING_INVESTMENT。
- fee 固定填 1。

D. DIVIDEND_REINVESTMENT
- 如果不是 1000 股整數倍，而且成交金額明顯不是約 10000 元，例如只有數千元、兩三萬元或其他與固定定期定額金額差距較大的零股交易，通常視為股息再投入。
- acquisition_type 填 DIVIDEND_REINVESTMENT。
- fee 固定填 1。

4. 判斷優先順序
請按照以下順序判斷：
- 單價為 0 -> STOCK_DIVIDEND
- 1000 股的整數倍 -> MANUAL_BUY
- 零股且成交金額約 10000 元 -> RECURRING_INVESTMENT
- 零股且成交金額明顯偏離 10000 元 -> DIVIDEND_REINVESTMENT

5. 只保留以下交易
- 自行買進
- 定期定額
- 股息再投入
- 股票股利／配股

以下類型全部排除：
- 賣出
- 轉出
- 借券
- 還券
- 其他無法支援或無法確認的紀錄

6. symbol
- symbol 保留台股原始股票代號。
- 例如：0050、006208、00878、00929、2330、2883。
- 不要刪除前面的 0。
- 不要轉成數字格式或加小數點。

7. quantity
- quantity 必須是至少 1 股的整數。
- 不要加入逗號，例如 10000 股要輸出成 10000。

8. price
- price 填每股成交價。
- MANUAL_BUY、RECURRING_INVESTMENT、DIVIDEND_REINVESTMENT 都要保留成交單價。
- STOCK_DIVIDEND 的 price 留空。

9. fee
- MANUAL_BUY：以 quantity × price × 0.1425% 計算，四捨五入至整數。
- RECURRING_INVESTMENT：固定填 1。
- DIVIDEND_REINVESTMENT：固定填 1。
- STOCK_DIVIDEND：固定填 0。
- 若原始資料有明確實際手續費，優先採用原始資料。

10. 不要臆測
- 如果日期、股票代號、股數或成交價格無法清楚辨識，不要猜測，直接排除該筆。
- 交易類型可依照上述「股數 + 成交金額 + 單價是否為 0」的規則判定。

11. 輸出格式
每筆資料格式必須為：
date,acquisition_type,symbol,quantity,price,fee

例如：
2024-06-13,MANUAL_BUY,00929,10000,20.89,298
2024-07-23,RECURRING_INVESTMENT,00929,503,19.83,1
2026-06-22,DIVIDEND_REINVESTMENT,0050,253,110.91,1
2025-11-12,STOCK_DIVIDEND,2883,50,,0

以下是我的原始台股交易資料：`;
}
function aiImportGuide() {
  if (!aiImportGuideOpen) return '';
  return `<div class="modal-backdrop ai-import-backdrop" id="aiImportBackdrop"><section class="ai-import-modal" role="dialog" aria-modal="true" aria-labelledby="aiImportTitle" aria-describedby="aiImportDescription"><div class="modal-header"><div><p class="eyebrow">AI 協助整理</p><h2 id="aiImportTitle">先整理，再匯入 CSV</h2></div><button class="modal-close" id="closeAiImportGuide" aria-label="關閉">×</button></div><p id="aiImportDescription">複製下方指令，連同券商對帳單、截圖或文字交給你常用的 AI；取得 CSV 後再回到這裡匯入。</p><textarea id="aiImportPrompt" class="ai-import-prompt" readonly aria-label="AI 整理持股指令">${aiImportPrompt()}</textarea><div class="ai-import-rules"><b>匯入前提醒</b><span>系統只接受買進相關紀錄；賣出資料目前不會納入持股計算。</span></div><div class="modal-actions"><button type="button" class="secondary" id="closeAiImportCancel">取消</button><button type="button" class="primary" id="copyAiImportPrompt">複製指令</button></div></section></div>`;
}
function dividendMonthlyChart(months, values, upcoming, average, selected) {
  const peak = Math.max(1, ...values);
  const step = 10 ** Math.floor(Math.log10(peak / 4));
  const interval = [1, 2, 2.5, 5, 10].find(unit => unit * step * 4 >= peak);
  const scale = interval * step * 4;
  const ticks = [0, 1, 2, 3, 4].map(i => {
    const value = scale * i / 4;
    const text = value >= 100000000 ? (value / 100000000) + '億'
      : value >= 10000 ? (value / 10000) + '萬' : Number(value.toPrecision(3));
    return `<span style="bottom:${25 * i}%"><small>${text}</small></span>`;
  });
  return `<div class="dividend-chart-title">
      <h2>每月股息</h2>
      <div class="dividend-key">
        <span><i class="legend-paid"></i>已入帳</span>
        <span><i class="legend-upcoming"></i>待入帳</span>
        <span><i class="legend-average"></i>月平均</span>
      </div>
    </div>
    <div class="dividend-chart">
      <div class="dividend-grid" aria-hidden="true">
        ${ticks.join('')}<i style="bottom:${average / scale * 100}%"></i>
      </div>
      <ol class="dividend-months" aria-label="每月股息合計，單位為元">
        ${values.map((value, i) => {
          const pending = upcoming[i];
          const paid = Math.max(0, value - pending);
          const split = pending && paid ? '部分待發' : pending ? '待入帳' : '已入帳';
          const summary = `${i + 1} 月 · ${fmt(value)}${value ? ' · ' + split : ''}`;
          return `<li>
            <button type="button" data-dividend-month="${escapeHtml(months[i])}"
              aria-pressed="${selected === i + 1}" aria-controls="dividendDetails"
              aria-label="${summary}，已入帳 ${fmt(paid)}，待入帳 ${fmt(pending)}">
              <span class="dividend-bar" style="height:${value / scale * 100}%">
                <i class="legend-paid" style="height:${value ? paid / value * 100 : 0}%"></i>
                <i class="legend-upcoming" style="height:${value ? pending / value * 100 : 0}%"></i>
              </span>
              <b>${value ? money.format(value) : '—'}</b>
              <span class="dividend-month-label">${i + 1}<span> 月</span></span>
              <span class="dividend-tooltip" aria-hidden="true">
                ${summary}<br>已入帳 ${fmt(paid)} · 待入帳 ${fmt(pending)}
              </span>
            </button>
          </li>`;
        }).join('')}
      </ol>
    </div>`;
}

function dividendEvent(row) {
  const status = !row.paymentDate ? '待確認' : isUpcomingDividend(row) ? '待入帳' : '已入帳';
  const name = cacheFor(row.symbol)?.name || '';
  return `<tr class="dividend-event">
    <th scope="row"><b>${escapeHtml(row.symbol)}</b> <small>${escapeHtml(name)}</small></th>
    <td class="receipt-ex"><span>除息 </span>${escapeHtml(row.exDate || '待確認')}</td>
    <td class="receipt-payment"><span>發放 </span>${escapeHtml(row.paymentDate || '待確認')}</td>
    <td class="receipt-cash"><span>× </span>${fmtPerShare(row.cash)}</td>
    <td class="receipt-shares">${fmtShares(row.eligible)}<span> 股</span></td>
    <td class="receipt-amount">${fmt(row.amount)}</td>
    <td class="receipt-state ${status === '已入帳' ? '' : 'is-pending'}">${status}</td>
  </tr>`;
}

function dividendDetails(rows, symbols, selectedMonth, selectedStock) {
  const stockRows = rows.filter(row => !selectedStock || row.symbol === selectedStock);
  const matches = stockRows.filter(row => !selectedMonth || Number(row.basis.slice(5, 7)) === selectedMonth)
    .sort((a, b) => a.basis.localeCompare(b.basis) || a.symbol.localeCompare(b.symbol));
  const sum = events => events.reduce((total, row) => total + row.amount, 0);
  const pageSize = 6;
  const pages = Math.ceil(matches.length / pageSize);
  const index = Math.min(dividendFilters.index ?? 0, Math.max(0, pages - 1));
  const visible = matches.slice(index * pageSize, (index + 1) * pageSize);
  const option = (value, label, selected) =>
    `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  const annual = selectedStock ? `<p class="dividend-stock-total">${escapeHtml(selectedStock)} 全年 ${fmt(sum(stockRows))}
    · 已入帳 ${fmt(sum(stockRows.filter(row => !isUpcomingDividend(row))))}
    · 待入帳 ${fmt(sum(stockRows.filter(isUpcomingDividend)))}</p>` : '';
  return `<section class="panel dividend-details" id="dividendDetails">
    <div class="dividend-heading">
      <div class="dividend-caption">
        <h2>配息明細</h2>
        <span role="status">${matches.length} 筆 · 合計 <strong>${fmt(sum(matches))}</strong></span>
      </div>
      <div class="dividend-actions">
        <select id="dividendMonth" aria-label="配息月份">
          ${option(0, '全部月份', selectedMonth)}
          ${Array.from({length:12}, (_, i) => option(i + 1, (i + 1) + ' 月', selectedMonth)).join('')}
        </select>
        <select id="dividendStock" aria-label="股票">
          ${option('', '全部持股', selectedStock)}
          ${symbols.map(symbol => option(symbol, symbol + ' ' + (cacheFor(symbol)?.name || ''), selectedStock)).join('')}
        </select>
      </div>
    </div>
    ${annual}
    ${matches.length ? `<table class="dividend-table" aria-label="配息紀錄">
      <thead><tr><th scope="col">持股</th><th scope="col">除息日</th><th scope="col">發放日</th>
        <th scope="col">每股股息</th><th scope="col">股數</th><th scope="col">股息</th><th scope="col">狀態</th></tr></thead>
      <tbody>${visible.map(dividendEvent).join('')}</tbody>
    </table>` : `<div class="dividend-no-match">${selectedMonth} 月沒有符合條件的配息紀錄。
      <button class="secondary" id="dividendAll" type="button">查看全年配息</button></div>`}
    ${pages > 1 ? `<div class="dividend-pagination">
      <button class="secondary" type="button" id="dividendPrev" data-index="${index - 1}" ${index === 0 ? 'disabled' : ''}>上一頁</button>
      <span role="status">${index + 1} / ${pages}</span>
      <button class="secondary" type="button" id="dividendNext" data-index="${index + 1}" ${index + 1 === pages ? 'disabled' : ''}>下一頁</button>
    </div>` : ''}
  </section>`;
}

function dividendToolbar(years = [], year = '', count = 0) {
  const byPayment = settings.dividendDateBasis === 'PAYMENT_DATE';
  return `<div class="dividend-controls">
    <div class="dividend-toolbar">
      ${years.length ? `<div class="dividend-actions">
        <label class="dividend-year-picker" for="dividendYear">
          <span>顯示年度</span><select id="dividendYear">
            ${years.map(y => `<option value="${escapeHtml(y)}" ${y === year ? 'selected' : ''}>${escapeHtml(y)} 年</option>`).join('')}
          </select>
        </label>
        <span class="dividend-count">${count} 檔配息</span>
      </div>` : '<h2>股息歸屬方式</h2>'}
      <div class="dividend-basis" role="group" aria-label="股息歸屬方式" aria-describedby="basisExample">
        <button type="button" id="dividendPayment" aria-pressed="${byPayment}">依發放日</button>
        <button type="button" id="dividendEx" aria-pressed="${!byPayment}">依除息日</button>
      </div>
    </div>
    <p id="basisExample" aria-live="polite">例如 6 月除息、7 月發放，股息會列入 <b>${byPayment ? 7 : 6} 月</b>。<span>切換後自動儲存，全站適用。</span></p>
  </div>`;
}

function dividendsPage() {
  const d = dividendSummary();
  if (!d.rows.length) return `<div class="dividend-page">
    ${dividendToolbar()}
    <section class="panel dividend-empty">
      <div class="empty-icon" aria-hidden="true"></div>
      <h2>尚未有可用配息資料</h2>
      <p>同步市場資料後，系統會依除息前的持股推估每筆現金股利。</p>
      <button class="primary" id="divSync">同步市場資料</button>
    </section>
  </div>`;
  const years = [...new Set(d.rows.map(row => row.basis.slice(0, 4)))].sort().reverse();
  const period = taipeiClock();
  const currentYear = String(period.year);
  const year = years.includes(String(dividendYear)) ? String(dividendYear) : (years.includes(currentYear) ? currentYear : years[0]);
  const yearLabel = escapeHtml(year);
  const yearRows = d.rows.filter(row => row.basis.startsWith(year));
  const symbols = [...new Set(yearRows.map(row => row.symbol))].sort((a, b) => a.localeCompare(b));
  const upcomingValues = Array(12).fill(0);
  const hasUnknownDate = yearRows.some(row => !row.paymentDate);
  for (const row of yearRows) {
    const i = Number(row.basis.slice(5, 7)) - 1;
    if (Number.isInteger(i) && i >= 0 && i < 12 && isUpcomingDividend(row)) {
      upcomingValues[i] += row.amount;
    }
  }
  const monthKeys = Array.from({length:12}, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const monthlyValues = monthKeys.map(key => d.monthly[key] || 0);
  const total = monthlyValues.reduce((sum, value) => sum + value, 0);
  const upcoming = upcomingValues.reduce((sum, value) => sum + value, 0);
  const paid = monthKeys.reduce((sum, key) => sum + (d.paidMonthly[key] || 0), 0);
  const paidToDate = monthKeys.slice(0, period.month).reduce((sum, key) => sum + (d.paidMonthly[key] || 0), 0);
  const average = year === currentYear ? paidToDate / period.month : total / 12;
  const averageHint = year === currentYear
    ? `今年 1 月至 ${period.month} 月已發放股息的平均，不含尚未發放的金額。`
    : '全年預估股息除以 12，無股息月份以 0 計算。';
  const selectedStock = symbols.includes(dividendFilters.stock) ? dividendFilters.stock : '';
  const selectedMonth = dividendFilters.month ?? (year === currentYear && monthlyValues[period.month - 1] ? period.month : 0);
  return `<div class="dividend-page">
    ${dividendToolbar(years, year, symbols.length)}
    <section class="panel dividend-overview" aria-label="${yearLabel} 年股息概況">
      <div class="dividend-metrics">
        <article><p>全年預估股息</p><strong>${fmt(total)}</strong></article>
        <article><p>已入帳</p><strong>${fmt(paid)}</strong></article>
        <article><p>待入帳</p><strong>${fmt(upcoming)}</strong></article>
        <article><p>平均月股息</p><strong>${fmt(average)}</strong></article>
      </div>
      ${dividendMonthlyChart(monthKeys, monthlyValues, upcomingValues, average, selectedMonth)}
      ${hasUnknownDate ? '<p class="dividend-note">發放日未確認的紀錄，暫以除息日判定入帳。</p>' : ''}
    </section>
    ${dividendDetails(yearRows, symbols, selectedMonth, selectedStock)}
    <p class="dividend-note">圖表顯示全部持股，依除息前最後交易日的持股與每股現金股利估算。全年合計包含已公告、尚未發放的股息。<br>
      平均月股息為${averageHint}</p>
  </div>`;
}

function bindDividendFilters() {
  const container = document.querySelector('.dividend-page');
  if (!container) return;
  function refresh(changes, selector) {
    dividendFilters = { ...dividendFilters, index:0, ...changes };
    render();
    const target = document.querySelector(selector);
    const focus = target?.disabled ? document.querySelector('.dividend-pagination button:enabled') : target;
    focus?.focus({preventScroll:true});
  }
  const month = container.querySelector('#dividendMonth');
  const stock = container.querySelector('#dividendStock');
  for (const [id, basis] of [['dividendPayment','PAYMENT_DATE'], ['dividendEx','EX_DIVIDEND_DATE']]) {
    container.querySelector('#' + id).addEventListener('click', uiAction(async () => {
      if (settings.dividendDateBasis === basis) return;
      const revision = dataRevision;
      await saveSettingsPatch({dividendDateBasis:basis});
      if (revision !== dataRevision || dataMaintenance) return;
      if (page === 'dividends') {
        const selected = document.querySelector('#dividendMonth');
        refresh({month:selected ? Number(selected.value) : null}, '#' + id);
      } else if (page === 'overview' || page === 'budget') {
        refreshMarketView();
      }
    }, '股息歸屬方式未儲存'));
  }
  if (!month) return;
  container.querySelector('#dividendYear').addEventListener('change', event => {
    dividendYear = event.target.value;
    refresh({month:null, stock:''}, '#dividendYear');
  });
  month.addEventListener('change', () => refresh({month:Number(month.value)}, '#dividendMonth'));
  stock.addEventListener('change', () => refresh({stock:stock.value}, '#dividendStock'));
  container.querySelector('#dividendAll')?.addEventListener('click', () => refresh({month:0}, '#dividendMonth'));
  container.querySelectorAll('[data-dividend-month]').forEach(button => {
    const key = button.dataset.dividendMonth;
    const selector = `[data-dividend-month="${key}"]`;
    button.addEventListener('click', () => {
      const value = Number(key.slice(5));
      refresh({month:Number(month.value) === value ? 0 : value}, selector);
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        refresh({month:0}, selector);
        document.querySelector(selector)?.classList.add('hide-tip');
      }
    });
    button.addEventListener('pointerleave', () => button.classList.remove('hide-tip'));
    button.addEventListener('blur', () => button.classList.remove('hide-tip'));
  });
  container.querySelectorAll('.dividend-pagination button').forEach(button => {
    button.addEventListener('click', () => {
      refresh({index:Number(button.dataset.index)}, '#' + button.id);
    });
  });
}

function marketSyncPanel(summary = marketSyncSummary()) {
  const successTimes = marketCaches
    .map(cache => Date.parse(cache.lastSuccessAt || cache.syncedAt))
    .filter(Number.isFinite);
  const lastSuccess = successTimes.length
    ? new Date(Math.max(...successTimes)).toLocaleString('zh-TW', {timeZone:'Asia/Taipei', hour12:false})
    : '尚未同步';
  const status = {
    SYNCING:'同步中', EMPTY:'尚未匯入持股', PARTIAL:`${summary.errorCount} 檔需重試`,
    WAITING_FOR_CLOSE:'等待今日收盤', READY:'已同步', STALE:'部分待更新', PENDING:'等待同步',
  }[summary.state];
  const tone = summary.state === 'READY' ? 'is-ready' : summary.state === 'PARTIAL' ? 'has-error' : '';
  const expanded = document.querySelector('#marketInfo')?.getAttribute('aria-expanded') === 'true';
  const ready = summary.state === 'READY';
  const completion = `${summary.readyCount} / ${summary.symbols.length} 檔`;
  return `<section class="panel market-sync-panel" aria-label="市場資料同步">
    <div class="market-heading">
      <div class="market-heading-title">
        <span class="sync-chip ${tone}" role="status">${ready ? '✓ ' + completion + ' ' : ''}${status}</span>
        ${ready && successTimes.length ? `<span class="market-last">${escapeHtml(lastSuccess)} 更新</span>` : ''}
        <button type="button" id="marketInfo" aria-expanded="${expanded}" aria-controls="marketSchedule">同步說明</button>
      </div>
      <button type="button" id="marketSync" aria-label="${escapeHtml(syncProgress || '重新整理全部市場資料')}" ${marketSyncInProgress ? 'disabled aria-busy="true"' : ''}>
        ${navIcon('market-data')}<span>${escapeHtml(syncProgress || '重新整理')}</span>
      </button>
    </div>
    ${summary.errorCount ? `<p class="market-retry" role="status">${summary.rows.filter(row => row.errors.length)
      .map(row => escapeHtml(row.symbol)).join('、')} 尚有資料待更新，已保留舊資料。</p>` : ''}
    <div class="market-schedule" id="marketSchedule" ${expanded ? '' : 'hidden'}>
      <dl class="market-sync-facts">
        <div><dt>已完成同步</dt><dd>${summary.readyCount} <span>/ ${summary.symbols.length} 檔持股</span></dd></div>
        <div><dt>預期檢查至</dt><dd>${escapeHtml(summary.target)}</dd></div>
        <div><dt>最新實際收盤</dt><dd>${escapeHtml(summary.latestDate || '尚未取得')}</dd></div>
        <div><dt>上次成功（台北）</dt><dd>${escapeHtml(lastSuccess)}</dd></div>
      </dl>
      <p>首次匯入交易時會同步到最近完整收盤日。FinMind 約在交易日 17:30 更新股價，系統從 17:30 起自動補齊新資料。</p>
      <p>若當日尚無報價，會保留舊價格，依序間隔 5、10、20、40 分鐘重試，之後最多每 60 分鐘重試一次。跨日後會在下個排程檢查。股價與配息分開記錄，缺少報價的股票不會標為完成。</p>
    </div>
  </section>`;
}
function marketDataPage() {
  const summary = marketSyncSummary();
  return `<div class="market-page">${marketSyncPanel(summary)}${marketBrowser.render(summary)}</div>`;
}
function settingSwitch(id, title, description, checked) {
  return `<label class="setting-switch">
    <input type="checkbox" id="${id}" data-setting-control ${checked ? 'checked' : ''} />
    <span class="setting-switch-copy"><b>${title}</b>${description ? `<small>${description}</small>` : ''}</span>
    <span class="setting-switch-track" aria-hidden="true"></span>
  </label>`;
}

function chartSettingsPanel() {
  const showReturn = settings.showTotalReturn ?? true;
  return `<div class="chart-settings" role="group" aria-label="資產走勢顯示內容">
    <div class="chart-preferences">
      <section class="panel">
        <h2>里程碑</h2>
        ${settingSwitch('showTotalAsset','資產里程碑','持股市值跨越新門檻時加上標記。',settings.showTotalAsset ?? true)}
        ${settingSwitch('showTotalReturn','累積成果里程碑','累積投資成果達到指定金額時加上標記。',showReturn)}
        <label class="setting-number-field ${showReturn?'':'is-disabled'}">累積成果的標記間隔（萬元）
          <input id="gainMilestoneInterval" data-setting-control type="number" min="1" max="10000" step="1" inputmode="numeric"
            value="${gainMilestoneInterval()/10000}" ${showReturn?'':'disabled'} aria-describedby="gainMilestoneIntervalHint" />
          <small id="gainMilestoneIntervalHint">可設定 1～10000 萬元。</small>
        </label>
      </section>
      <section class="panel">
        <h2>提示內容</h2>
        <label class="setting-number-field">直接顯示的交易筆數
          <input id="trendTooltipEventLimit" data-setting-control type="number" min="1" max="20" step="1" inputmode="numeric"
            value="${trendTooltipEventLimit()}" aria-describedby="trendTooltipEventLimitHint" />
          <small id="trendTooltipEventLimitHint">滑過資料點時先顯示 1～20 筆，其餘可點選查看。</small>
        </label>
      </section>
    </div>
    <section class="panel">
      <h2>交易事件點</h2><p>選擇要在資產走勢上標記的交易類別。</p>
      ${TREND_EVENT_MARKER_SETTINGS.map(({id,label}) => settingSwitch(id,label,'',settings[id] ?? true)).join('')}
    </section>
  </div>`;
}

function budgetItemFromForm(form) {
  const data=new FormData(form), mode=String(data.get('calculationMode')), amount=mode==='REPLACEMENT' ? form.querySelector('#budgetReplacementAmount')?.value : data.get('occurrenceAmount');
  const baseMonth=mode==='REPLACEMENT' ? form.querySelector('#budgetReplacementBaseMonth')?.value : data.get('amountBaseMonth');
  return { bucket:String(data.get('bucket')), category:String(data.get('category')), name:String(data.get('name')||'').trim(), calculationMode:mode, occurrenceAmount:String(amount||''), frequency:String(data.get('frequency')||'MONTHLY'), intervalCount:String(data.get('intervalCount')||'1'), replacementCycleYears:String(data.get('replacementCycleYears')||'4'), amountBaseMonth:String(baseMonth||''), adjustForInflation:data.get('adjustForInflation')==='true', note:String(data.get('note')||'').trim() };
}
function showBudgetErrors(form, errors) {
  form.querySelectorAll('.field-error').forEach(el=>el.textContent=''); form.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  errors.forEach(error=>{const field=form.querySelector(`#${error.field}`);let hint=form.querySelector(`#${error.field}-error`);if(field)field.setAttribute('aria-invalid','true');if(field&&!hint){hint=document.createElement('small');hint.id=`${error.field}-error`;hint.className='field-error';field.insertAdjacentElement('afterend',hint);const describedBy=field.getAttribute('aria-describedby')||'';field.setAttribute('aria-describedby',`${describedBy} ${hint.id}`.trim());}if(hint)hint.textContent=error.message;});
  const summary=form.querySelector('#budgetErrorSummary'); summary.hidden=false; summary.querySelector('ul').innerHTML=errors.map(error=>`<li><button type="button" data-error-field="${escapeHtml(error.field)}">${escapeHtml(error.message)}</button></li>`).join('');
  summary.querySelectorAll('[data-error-field]').forEach(button=>button.addEventListener('click',()=>{
    const field=form.querySelector(`#${button.dataset.errorField}`);
    field?.focus();
    field?.scrollIntoView({block:'center',behavior:'auto'});
  }));
  summary.focus();
}
function validateBudgetItem(item) {
  const errors=[];
  if (!item.name) errors.push({field:'budgetName',message:'請填寫項目名稱。'});
  if (item.occurrenceAmount === '' || !(Number(item.occurrenceAmount) >= 0)) errors.push({field:item.calculationMode==='REPLACEMENT'?'budgetReplacementAmount':'budgetAmount',message:'請填寫 0 元以上的金額。'});
  if (item.calculationMode==='REPLACEMENT' && !(Number(item.replacementCycleYears)>=0.1 && Number(item.replacementCycleYears)<=50)) errors.push({field:'budgetReplacementCycle',message:'汰換週期請填寫 0.1 到 50 年。'});
  if (item.calculationMode==='RECURRING' && ['EVERY_N_MONTHS','EVERY_N_YEARS'].includes(item.frequency) && !(Number(item.intervalCount)>=1 && Number(item.intervalCount)<=120)) errors.push({field:'budgetInterval',message:'間隔請填寫 1 到 120。'});
  if (!isYearMonth(item.amountBaseMonth) || item.amountBaseMonth>currentYearMonth()) errors.push({field:item.calculationMode==='REPLACEMENT'?'budgetReplacementBaseMonth':'budgetAmountBaseMonth',message:'金額基準月不能晚於本月。'});
  return errors;
}
function mirrorBudgetAmount(source) {
  const recurring=document.querySelector('#budgetAmount'), replacement=document.querySelector('#budgetReplacementAmount');
  if(!recurring||!replacement)return;
  if(source==='replacement') recurring.value=replacement.value;
  else replacement.value=recurring.value;
  updateBudgetPreview();
}
function mirrorBudgetBaseMonth(source) { const recurring=document.querySelector('#budgetAmountBaseMonth'),replacement=document.querySelector('#budgetReplacementBaseMonth');if(!recurring||!replacement)return;if(source==='replacement')recurring.value=replacement.value;else replacement.value=recurring.value;updateBudgetPreview(); }
function updateBudgetPreview() {
  const form=document.querySelector('#budgetItemForm'); if(!form) return; const item=budgetItemFromForm(form), existing=budgetItems.find(row => recordKey(row.id) === budgetEditId), annual=currentAnnualBudget({...item,amountBaseMonth:budgetItemBaseMonthForSave(item, existing, currentYearMonth())}), preview=document.querySelector('#budgetPreview'); if(preview)preview.textContent=`每年 ${fmt(annual)} · 每月 ${fmt(annual/12)}`;
  const mode=item.calculationMode==='REPLACEMENT', frequencyField=document.querySelector('#budgetFrequencyField'), intervalField=document.querySelector('#budgetIntervalField'), recurringFields=document.querySelector('#budgetRecurringFields'), replacementFields=document.querySelector('#budgetReplacementFields'), customMonths=item.frequency==='EVERY_N_MONTHS', customYears=item.frequency==='EVERY_N_YEARS';
  if(frequencyField)frequencyField.hidden=mode;if(recurringFields)recurringFields.hidden=mode;if(replacementFields)replacementFields.hidden=!mode;
  if(intervalField){intervalField.hidden=mode || !(customMonths||customYears);const label=intervalField.firstChild,hint=intervalField.querySelector('small');if(label?.nodeType===3)label.nodeValue=customMonths?'每隔幾個月？':'每隔幾年？';if(hint)hint.textContent=customMonths?'例如每 3 個月一次。':'例如每 2 年一次。';}
  document.querySelectorAll('.budget-mode-card').forEach(card=>card.classList.toggle('selected',card.querySelector('input')?.checked));
  const prompt=document.querySelector('#replacementSuggestion'), name=item.name, isDurable=item.category==='REPLACEMENT'||/(手機|平板|電腦|筆電|螢幕|家電|家具|車|裝修)/.test(name); if(prompt)prompt.hidden=mode||!isDurable;
}
async function saveBudgetItem(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const item = budgetItemFromForm(form);
  const errors = validateBudgetItem(item);
  if (errors.length) { showBudgetErrors(form, errors); return; }
  const now = new Date().toISOString();
  const existing = budgetItems.find(row => recordKey(row.id) === budgetEditId);
  const sortOrder = existing?.bucket === item.bucket ? existing.sortOrder : budgetItems.filter(row => row.bucket === item.bucket).length;
  const record = {
    ...existing, ...item, id:existing?.id || uid(), planId:budgetPlan()?.id || 'default',
    occurrenceAmount:Number(item.occurrenceAmount), intervalCount:Number(item.intervalCount),
    replacementCycleYears:Number(item.replacementCycleYears),
    amountBaseMonth:budgetItemBaseMonthForSave(item, existing, currentYearMonth()),
    isActive:existing?.isActive ?? true, sortOrder, createdAt:existing?.createdAt || now, updatedAt:now,
  };
  await budgetItemRepository.save(record);
  budgetListFilter = '';
  collapsedBudgetGroups.set(record.bucket, false);
  formDrafts.discard('budgetItemForm');
  budgetEditId = null;
  budgetDraft = null;
  budgetEditorOpen = false;
  const onboardingCompleted = await load({ announceOnboardingCompletion:true });
  if (!onboardingCompleted) toast(existing ? '已儲存預算項目' : '已新增預算項目');
}
async function setBudgetInflationRate(input) {
  if (budgetEditorOpen || budgetInflationSaving || dataMaintenance) return;
  const rate = Number(input.value);
  if (!input.value.trim() || !Number.isFinite(rate) || rate < 0 || rate > 10) {
    input.value = String(settings.retirementInflationRate);
    throw Error('年通膨率請填寫 0 到 10%。');
  }
  if (rate === Number(settings.retirementInflationRate)) return;
  const focused = document.activeElement;
  const stepper = input.closest?.('.number-stepper');
  const focusedControl = focused === input || stepper?.contains?.(focused);
  const stepDirection = focused?.dataset?.numberStepDirection;
  budgetInflationSaving = true;
  setNumberDisabled(input, true);
  try {
    if ((await projectionAutosave.flush()) === false) throw Error('退休試算設定尚未儲存，請先重試。');
    if (dataMaintenance) return;
    await saveSettingsPatch({ retirementInflationRate:rate });
  } finally {
    budgetInflationSaving = false;
    setNumberDisabled(input, false);
  }
  if (page === 'budget' && !dataMaintenance) {
    const restoreFocus = focusedControl && (document.activeElement === focused || document.activeElement === document.body);
    render();
    if (restoreFocus) {
      const replacement = document.querySelector('#budgetInflationRate');
      const next = stepDirection ? replacement?.closest('.number-stepper')?.querySelector(`[data-number-step-direction="${stepDirection}"]`) : replacement;
      next?.focus({preventScroll:true});
    }
    toast('已更新年通膨率');
  }
}
async function saveBudgetPreference(changes) {
  if (dataMaintenance) return;
  const revision = dataRevision;
  const changed = await personalCommands.enqueue(async () => {
    const current = budgetPlan();
    if (!current || Object.entries(changes).every(([key, value]) => current[key] === value)) return false;
    const next = await patchBudgetPlan(current, { ...changes, updatedAt:new Date().toISOString() });
    if (revision === dataRevision) budgetPlans = [next];
    return true;
  });
  if (changed && page === 'budget' && revision === dataRevision) refreshBudgetPreferences();
}
function setBudgetBuffer(rate) {
  const value = Number(rate);
  if (String(rate).trim() === '' || !Number.isFinite(value) || value < 0 || value > 50) {
    throw Error('安全緩衝率請填寫 0 到 50%。');
  }
  return saveBudgetPreference({ bufferRateBps:Math.round(value * 100) });
}
function setBudgetTargetMode(mode) { return saveBudgetPreference({ selectedTarget:mode }); }
function focusBudgetEditor() {
  requestAnimationFrame(() => {
    document.querySelector('.budget-editor')?.scrollIntoView?.({ block:'start' });
    document.querySelector('#budgetName')?.focus({ preventScroll:true });
  });
}
async function openBudgetEditor(draft = null, id = null) {
  if (budgetInflationSaving || dataMaintenance) return;
  const revision = dataRevision;
  if (formDrafts.has('budgetItemForm') && !await confirmDestructive({
    title:'捨棄目前的生活費草稿？', description:'繼續開啟另一個項目會取代正在編輯的內容。',
    confirmLabel:'捨棄草稿', cancelLabel:'繼續編輯',
  })) return;
  if (revision !== dataRevision || page !== 'budget') return;
  formDrafts.discard('budgetItemForm');
  budgetEditId = id;
  budgetDraft = draft;
  budgetReorderMode = false;
  budgetEditorOpen = true;
  render();
  focusBudgetEditor();
}
function closeBudgetEditor() {
  const editedId = budgetEditId;
  formDrafts.discard('budgetItemForm');
  budgetEditId = null;
  budgetDraft = null;
  budgetEditorOpen = false;
  render();
  const previous = editedId && [...document.querySelectorAll('[data-budget-edit]')]
    .find(button => button.dataset.budgetEdit === editedId);
  (previous || document.querySelector('#startBudget'))?.focus();
}
function addBudgetSuggestion(index) { const suggestion=BUDGET_SUGGESTIONS[index];if(!suggestion)return;openBudgetEditor({bucket:'NEED',category:suggestion.category,name:suggestion.name,calculationMode:suggestion.category==='REPLACEMENT'?'REPLACEMENT':'RECURRING',occurrenceAmount:'',frequency:suggestion.frequency || 'ANNUAL',intervalCount:'1',replacementCycleYears:'4',amountBaseMonth:currentYearMonth(),note:''}); }
async function deleteBudgetItem(id) {
  const item = budgetItems.find(row => recordKey(row.id) === id);
  if (!item || !await confirmDestructive({
    title: `刪除「${item.name}」？`,
    description: '刪除後，這筆支出不再計入退休目標。',
    details: [`退休月現金流目標將減少 ${fmt(Math.max(0,budgetSummary().targetMonthly-calculateBudgetSummaryAt(budgetPlan(),budgetItems.filter(row=>row.id!==item.id),{inflationRate:Number(settings.retirementInflationRate)/100,asOfMonth:currentYearMonth(),fallbackBaseMonth:currentYearMonth()}).targetMonthly))}。`, '刪除後可在 10 秒內復原。'],
    confirmLabel: '刪除項目',
  })) return;
  await budgetItemRepository.remove(item.id);
  budgetUndoItem = item;
  clearTimeout(budgetUndoTimer);
  budgetUndoTimer = setTimeout(() => { budgetUndoItem = null; if (page === 'budget') render(); }, 10000);
  await load();
  toast(`已刪除「${item.name}」`);
}
async function restoreBudgetItem() {
  if (!budgetUndoItem) return;
  const item = budgetUndoItem;
  await budgetItemRepository.save(item);
  budgetListFilter = '';
  collapsedBudgetGroups.set(item.bucket, false);
  budgetUndoItem = null;
  clearTimeout(budgetUndoTimer);
  await load();
  toast('已復原預算項目');
}
async function moveBudgetItem(id, direction, bucket) {
  const visible=orderedBudgetItems(budgetItems).filter(item=>item.bucket===bucket);
  const currentIndex=visible.findIndex(item => recordKey(item.id) === id), targetIndex=currentIndex+(direction==='up'?-1:1);
  if(currentIndex<0 || targetIndex<0 || targetIndex>=visible.length)return;
  const current=visible[currentIndex]; [visible[currentIndex],visible[targetIndex]]=[visible[targetIndex],visible[currentIndex]];
  const nextById=new Map(visible.map((item,index)=>[item.id,{...item,sortOrder:index,updatedAt:new Date().toISOString()}]));
  const updates=[...nextById.values()]; await budgetItemRepository.saveMany(updates);
  budgetItems=budgetItems.map(item=>nextById.get(item.id)||item);
  render();
  const controls = [...document.querySelectorAll('[data-budget-move]')].filter(button =>
    button.dataset.budgetId === id && !button.disabled);
  const next = controls.find(button => button.dataset.budgetMove === direction) || controls[0];
  next?.focus();
  toast(`已將「${current.name}」${direction==='up'?'上移':'下移'}`);
}
function stageTransactionsForUndo(rows) {
  transactionUndoRows = rows;
  clearTimeout(transactionUndoTimer);
  transactionUndoTimer = setTimeout(() => {
    transactionUndoRows = [];
    document.querySelector('#undoTransactionDelete')?.closest('.budget-undo')?.remove();
  }, 10000);
}
function clearUndoHistory() {
  formDrafts.clear();
  budgetEditorOpen = transactionModalOpen = false;
  budgetDraft = budgetEditId = transactionEditId = null;
  clearTimeout(transactionUndoTimer);
  clearTimeout(budgetUndoTimer);
  transactionUndoRows=[];
  budgetUndoItem=null;
}
async function restoreDeletedTransactions() {
  if (!transactionUndoRows.length) return;
  const rows = transactionUndoRows;
  await transactionRepository.saveMany(rows);
  transactionUndoRows = [];
  clearTimeout(transactionUndoTimer);
  await load();
  toast(rows.length === 1 ? '已復原交易紀錄' : `已復原 ${money.format(rows.length)} 筆交易紀錄`);
}
function startBudgetItem() {
  if (budgetEditorOpen && !budgetEditId) return focusBudgetEditor();
  return openBudgetEditor();
}
function openBudgetFromNavigation(button) {
  navigateToPage('budget');
  if (button.dataset.budgetIntent === 'add') return startBudgetItem();
}
function bindBudgetHighlights() {
  const grid = document.querySelector('.budget-summary-grid');
  if (!grid) return;
  for (const button of grid.querySelectorAll('[data-budget-target]')) {
    button.addEventListener('click',uiAction(async () => {
      await setBudgetTargetMode(button.dataset.budgetTarget);
      if (page === 'budget' && !button.isConnected && document.activeElement === document.body) {
        const parent = button.classList.contains('budget-choice') ? '.budget-comparison' : '.budget-total';
        document.querySelector(`${parent} [data-budget-target="${button.dataset.budgetTarget}"]`)?.focus({preventScroll:true});
      }
    }));
  }
  for (const button of grid.querySelectorAll('[data-budget-buffer]')) {
    button.addEventListener('click', () => {
      document.querySelector('#budgetGoalSettings').open = true;
      const input = document.querySelector('#customBufferRate');
      input.scrollIntoView({block:'center'});
      input.focus({preventScroll:true});
    });
  }
}

function bindBudgetPage() {
  bindBudgetHighlights();
  document.querySelector('.budget-list-add')?.addEventListener('click',startBudgetItem);
  document.querySelector('.budget-page')?.addEventListener('click', event => {
    const filter = event.target.closest('[data-budget-filter]');
    if (!filter) return;
    budgetListFilter = filter.dataset.budgetFilter;
    if (budgetListFilter) collapsedBudgetGroups.set(budgetListFilter, false);
    render();
    const heading = document.querySelector('.budget-list-section:not([hidden]) [data-budget-group]');
    heading?.focus({preventScroll:true});
    document.querySelector('.budget-list')?.scrollIntoView({block:'start'});
  });
  for (const button of document.querySelectorAll('[data-budget-group]')) {
    button.addEventListener('click', () => {
      const bucket = button.dataset.budgetGroup;
      const collapse = button.getAttribute('aria-expanded') === 'true';
      collapsedBudgetGroups.set(bucket, collapse);
      document.querySelector(`#budget-items-${bucket}`).hidden = collapse;
      button.setAttribute('aria-expanded', String(!collapse));
    });
  }
  for (const button of document.querySelectorAll('[data-budget-period]')) {
    button.addEventListener('click', () => {
      budgetAnnualView = button.dataset.budgetPeriod === 'year';
      render();
      document.querySelector('[data-budget-period][aria-pressed="true"]')?.focus({preventScroll:true});
    });
  }
  for (const menu of document.querySelectorAll('.budget-item-menu')) {
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.open) {
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    });
    menu.addEventListener('focusout', event => {
      if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
    });
  }
  document.querySelector('.budget-page')?.addEventListener('click', event => {
    const openMenu = document.querySelector('.budget-item-menu[open]');
    if (openMenu && !openMenu.contains(event.target)) openMenu.open = false;
  });
  const inflationInput = document.querySelector('#budgetInflationRate');
  inflationInput?.addEventListener('change',uiAction(event=>setBudgetInflationRate(event.currentTarget),'無法儲存年通膨率'));
  inflationInput?.addEventListener('keydown',event=>{
    if(event.key==='Enter'){event.preventDefault();inflationInput.blur();}
  });
  document.querySelector('#budgetAdjustForInflation')?.addEventListener('change',updateBudgetPreview);
  document.querySelector('#startBudget')?.addEventListener('click',startBudgetItem);
  document.querySelector('[data-budget-reorder]')?.addEventListener('click',()=>{
    budgetReorderMode=!budgetReorderMode;
    budgetListFilter='';
    render();
    requestAnimationFrame(()=>document.querySelector('[data-budget-reorder]')?.focus({preventScroll:true}));
  });
  document.querySelectorAll('[data-budget-suggestion]').forEach(button=>button.addEventListener('click',()=>addBudgetSuggestion(Number(button.dataset.budgetSuggestion))));
  document.querySelector('#budgetItemForm')?.addEventListener('submit',uiAction(saveBudgetItem)); document.querySelectorAll('input[name="calculationMode"]').forEach(input=>input.addEventListener('change',updateBudgetPreview));document.querySelector('#budgetFrequency')?.addEventListener('change',updateBudgetPreview);document.querySelector('#budgetCategory')?.addEventListener('change',updateBudgetPreview);document.querySelector('#budgetName')?.addEventListener('input',updateBudgetPreview);document.querySelector('#budgetAmount')?.addEventListener('input',()=>mirrorBudgetAmount('recurring'));document.querySelector('#budgetReplacementAmount')?.addEventListener('input',()=>mirrorBudgetAmount('replacement'));document.querySelector('#budgetAmountBaseMonth')?.addEventListener('input',()=>mirrorBudgetBaseMonth('recurring'));document.querySelector('#budgetReplacementBaseMonth')?.addEventListener('input',()=>mirrorBudgetBaseMonth('replacement'));document.querySelector('#budgetInterval')?.addEventListener('input',updateBudgetPreview);document.querySelector('#budgetReplacementCycle')?.addEventListener('input',updateBudgetPreview);document.querySelector('#useReplacementMode')?.addEventListener('click',()=>{const mode = document.querySelector('#budgetModeReplacement'); mode.checked = true; mode.dispatchEvent(new Event('change', { bubbles:true }));});
  updateBudgetPreview();
  document.querySelector('#cancelBudgetEdit')?.addEventListener('click', closeBudgetEditor);
  document.querySelectorAll('[data-budget-edit]').forEach(button => {
    button.addEventListener('click', () => openBudgetEditor(null, button.dataset.budgetEdit));
  });
  document.querySelectorAll('[data-budget-toggle]').forEach(button => button.addEventListener('click', uiAction(async () => {
    const item = budgetItems.find(row => recordKey(row.id) === button.dataset.budgetToggle);
    if (!item) return;
    await budgetItemRepository.save({...item, isActive:item.isActive === false, updatedAt:new Date().toISOString()});
    await load();
  })));
  document.querySelectorAll('[data-budget-move]').forEach(button => button.addEventListener('click',
    uiAction(() => moveBudgetItem(button.dataset.budgetId, button.dataset.budgetMove, button.dataset.budgetBucket))));
  document.querySelectorAll('[data-budget-delete]').forEach(button => button.addEventListener('click',
    uiAction(() => deleteBudgetItem(button.dataset.budgetDelete))));
  document.querySelector('#undoBudgetDelete')?.addEventListener('click', uiAction(restoreBudgetItem));
}
function bindMobileNavigation() {
  mobileNavigationCleanup?.();
  mobileNavigationCleanup=null;
  const aside=document.querySelector('.shell > aside'),panel=document.querySelector('#mobileNavigationPanel'),toggle=document.querySelector('.mobile-menu-toggle'),close=document.querySelector('.mobile-nav-close'),backdrop=document.querySelector('.mobile-nav-backdrop');
  if(!aside||!panel||!toggle||!close||!backdrop)return;
  const breakpoint=globalThis.matchMedia?.('(max-width: 800px)');
  const isMobile=()=>breakpoint?.matches ?? globalThis.innerWidth<=800;
  const setOpen=(open,restoreFocus=false)=>{
    open=Boolean(open&&isMobile());
    aside.classList.toggle('mobile-nav-is-open',open);
    backdrop.classList.toggle('is-visible',open);
    backdrop.setAttribute('aria-hidden',String(!open));
    backdrop.tabIndex=open?0:-1;
    toggle.setAttribute('aria-expanded',String(open));
    panel.inert=isMobile()&&!open;
    if(isMobile())panel.setAttribute('aria-hidden',String(!open));
    else panel.removeAttribute('aria-hidden');
    document.body.classList.toggle('mobile-nav-open',open);
    if(open)requestAnimationFrame(()=>close.focus());
    else if(restoreFocus)toggle.focus({preventScroll:true});
  };
  const syncBreakpoint=()=>{
    const focusInPanel=panel.contains(document.activeElement);
    const focusOnToggle=document.activeElement===toggle;
    setOpen(false,isMobile()&&focusInPanel);
    if(!isMobile()&&focusOnToggle)panel.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
  };
  breakpoint?.addEventListener('change',syncBreakpoint);
  mobileNavigationCleanup=()=>breakpoint?.removeEventListener('change',syncBreakpoint);
  setOpen(false);
  toggle.addEventListener('click',()=>setOpen(true));
  close.addEventListener('click',()=>setOpen(false,true));
  backdrop.addEventListener('click',()=>setOpen(false,true));
  panel.addEventListener('keydown',event=>{
    if(!isMobile())return;
    if(event.key==='Escape'){event.preventDefault();setOpen(false,true);return;}
    if(event.key!=='Tab')return;
    const controls=[...panel.querySelectorAll('button,a[href],select')].filter(element=>!element.inert&&!element.hidden);
    const first=controls[0],last=controls.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  });
}
function projectionValuesFromForm(form) {
  const data = new FormData(form);
  const fields = {};
  for (const key of ['birthMonth','otherMonthlyIncome','monthlyContribution','annualReturnRate','withdrawalRate']) fields[key] = data.get(key);
  return readProjectionInputs(fields, currentYearMonth());
}
function projectionError(values, controls) {
  const error = validateProjectionValues(values);
  if (error) return error;
  const expense = controls?.customExpense;
  if (expense != null && !(expense > 0 && expense <= 10000000)) {
    return { field:'monthlyExpense', message:'情境月生活費請填寫大於 0、至多 1,000 萬元的金額。' };
  }
  return null;
}

function refreshProjection(result, values, controls) {
  const input = projectionInput(values);
  const scenario = withScenarioExpense(input, controls?.customExpense);
  const projection = calculateRetirementProjection(scenario);
  let original = null;
  if (controls?.original) {
    const saved = readProjectionInputs(controls.original, input.currentMonth);
    if (!validateProjectionValues(saved) && input.currentMonthlyExpense > 0) {
      original = calculateRetirementProjection({ ...input, ...saved });
    }
  }
  updateProjectionResult(result, projection, original);
}

function updateProjectionResult(result, projection, original) {
  const selected = result.querySelector('#projectionRetirementChart')?.dataset.activeIndex;
  const timelineOpen = result.querySelector('.projection-timing')?.open;
  const expanded = result.querySelector('.chart-data-table')?.open;
  result.innerHTML = retirementProjectionResult(projection, original);
  bindProjectionChart(projection, result, selected, original);
  const table = result.querySelector('.chart-data-table');
  if (table && expanded) table.open = true;
  const timing = result.querySelector('.projection-timing');
  if (timing && timelineOpen) timing.open = true;
  result.querySelectorAll('[data-page]').forEach(button => {
    button.addEventListener('click', () => navigateToPage(button.dataset.page));
  });
}

function bindRetirementCalculator() {
  projectionInvalid = false;
  const form=document.querySelector('#retirementProjectionForm');if(!form)return;
  addProjectionMethodInfo(form);
  form.querySelector('.projection-jump')?.addEventListener('click', () => {
    const answer = document.querySelector('.projection-hero');
    answer?.focus({ preventScroll:true });
    answer?.scrollIntoView({ block:'start' });
  });
  form.querySelector('#adjustBudgetInflation')?.addEventListener('click', () => {
    navigateToPage('budget');
    const advanced = document.querySelector('#budgetGoalSettings');
    if (advanced) advanced.open = true;
    const input = document.querySelector('#budgetInflationRate');
    const target = input?.disabled ? input.closest('.budget-inflation-setting') : input;
    target?.scrollIntoView({ block:'center' });
    target?.focus({ preventScroll:true });
  });
  const result = form.querySelector('#retirementProjectionResult');
  const status = form.querySelector('#projectionSaveStatus');
  const birthHint = form.querySelector('#birthMonthHint');
  let planStatus = status.textContent;
  let revision = 0;
  function persist(values) {
    const version = ++revision;
    planStatus = '正在自動儲存…';
    projectionAutosave.schedule({
      retirementBirthMonth:values.birthMonth, retirementBirthMonthConfirmed:true,
      retirementCurrentAge:values.currentAge, retirementOtherMonthlyIncome:values.otherMonthlyIncome,
      retirementMonthlyContribution:values.monthlyContribution,
      retirementAnnualReturnRate:Number(form.elements.annualReturnRate.value),
      retirementWithdrawalRate:Number(form.elements.withdrawalRate.value), retirementSaleWithdrawalRateVersion:1,
    }, () => {
      if (version !== revision) return;
      planStatus = '已自動儲存';
      if (status.isConnected && !controls.original) status.textContent = planStatus;
    });
  }
  const controls = bindProjectionControls(form, savePlan => {
    if (dataMaintenance) return;
    const values = projectionValuesFromForm(form);
    const error = projectionError(values, controls);
    const trial = !!controls.original;
    const missingBirth = !values.birthMonth && !savePlan;
    birthHint.textContent = missingBirth ? '選擇出生年月後會自動開始試算。'
      : error?.field === 'birthMonth' ? error.message : `目前 ${values.currentAge} 歲`;
    form.querySelectorAll('input[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
    if (savePlan) {
      projectionInvalid = Boolean(error);
      if (error) {
        revision++;
        void projectionAutosave.cancel();
        planStatus = '試算條件尚未儲存';
      } else persist(values);
      if (cloudUser) updateAccountSaveState(accountSaveState);
    }
    status.textContent = trial ? '僅供試算 · 不儲存' : planStatus;
    if (error) {
      if (missingBirth) {
        result.innerHTML = retirementBirthMonthRequiredResult();
        return;
      }
      form.elements[error.field]?.setAttribute('aria-invalid', 'true');
      result.innerHTML = `<section class="panel projection-needs-data" role="alert">
        <h2>請修正試算條件以更新結果。</h2><p>${escapeHtml(error.message)}</p>
      </section>`;
      return;
    }
    refreshProjection(result, values, controls);
  });
  projectionControls.set(form, controls);
  bindProjectionChart(calculateRetirementProjection(projectionInput()),document);
}
function bindOverviewBirthMonth() {
  const form=document.querySelector('#overviewBirthMonthForm');if(!form)return;
  const input=form.elements.birthMonth,error=document.querySelector('#overviewBirthError'),status=document.querySelector('#overviewBirthSaveStatus');
  let edit = 0;
  let pendingValue = null;
  const update = async () => {
    if (dataMaintenance || !form.isConnected) return;
    const birthMonth = input.value;
    if (birthMonth === pendingValue) return;
    const version = ++edit;
    pendingValue = null;
    const currentAge = ageAtYearMonth(birthMonth, currentYearMonth());
    input.removeAttribute('aria-invalid');
    if (error) error.textContent = '';
    if (!birthMonth || birthMonth.length < 7) {
      if (status) status.textContent = birthMonth ? '格式為 YYYY-MM。' : '輸入後會自動開始試算。';
      return;
    }
    if (!isYearMonth(birthMonth) || !(currentAge >= 18 && currentAge <= 79)) {
      input.setAttribute('aria-invalid', 'true');
      if (error) error.textContent = '出生年月需對應目前 18 到 79 歲。';
      if (status) status.textContent = '';
      return;
    }
    pendingValue = birthMonth;
    if (status) status.textContent = '正在更新退休試算…';
    const revision = dataRevision;
    const isCurrent = () => version === edit && revision === dataRevision && form.isConnected;
    try {
      await saveSettingsPatch({
        retirementBirthMonth:birthMonth, retirementBirthMonthConfirmed:true, retirementCurrentAge:currentAge,
      });
      if (isCurrent()) render();
    } catch (failure) {
      if (isCurrent()) {
        if (status) status.textContent = '尚未儲存，請重試';
        reportOperationError(failure, '出生年月尚未儲存', () => isCurrent() && update());
      }
    } finally {
      if (version === edit) pendingValue = null;
    }
  };
  form.addEventListener('input',()=>void update());
  form.addEventListener('submit',event=>{event.preventDefault();void update();});
}
function bindTransactionActions(scope) {
  scope.querySelectorAll('[data-trend-symbol], [data-trend-transaction]').forEach(button => {
    button.addEventListener('click', () => openHoldingTrend(button));
  });
  scope.querySelectorAll('[data-edit-transaction]').forEach(button => {
    button.addEventListener('click', () => openTransactionModal(button.dataset.editTransaction));
  });
  scope.querySelectorAll('.delete').forEach(x => x.onclick = uiAction(async() => {
    const transaction = transactions.find(row => recordKey(row.id) === x.dataset.id);
    if (!transaction || !await confirmDestructive({title:'刪除這筆交易紀錄？',description:'這筆交易會從持股成本與退休試算中移除。',details:['刪除後可在 10 秒內復原。'],confirmLabel:'刪除交易'})) return;
    await transactionRepository.remove(transaction.id);
    stageTransactionsForUndo([transaction]);
    await load();
    toast('已刪除交易紀錄');
  }));
}

function bindTransactionTables(panel) {
  bindTransactionActions(panel);
  const records = transactionsBySymbol(transactions);
  const caches = indexMarketCaches(marketCaches);
  const { pricesBySymbol } = portfolioSnapshot();
  const asOfDate = today();
  for (const group of panel.querySelectorAll('[data-holding]')) {
    if (group.open) continue;
    // Native toggle also covers keyboard activation and the allocation legend.
    function populate() {
      if (!group.open || !group.isConnected) return;
      const symbol = group.dataset.holding;
      const latest = Object.hasOwn(pricesBySymbol, symbol) ? pricesBySymbol[symbol] : null;
      const body = group.querySelector('tbody');
      body.innerHTML = transactionRows(records.get(symbol).rows, latest, caches.get(symbol)?.splits, asOfDate);
      bindTransactionActions(body);
      group.removeEventListener('toggle', populate);
    }
    group.addEventListener('toggle', populate);
  }
}

function bind() {
  const holdingsPanel = document.querySelector('.holding-allocation')?.closest('.transactions-page');
  if (holdingsPanel) {
    bindHoldingAllocation(holdingsPanel);
    bindTransactionTables(holdingsPanel);
    const sort = holdingsPanel.querySelector('[data-sort-holdings]');
    const allocation = readHoldingAllocation(metrics());
    sort.addEventListener('click', () => {
      holdingsAscending = !holdingsAscending;
      const list = holdingsPanel.querySelector('.transaction-groups');
      const groups = [...list.children].sort((a, b) => compareHoldings(a.dataset.holding, b.dataset.holding, allocation));
      list.append(...groups);
      sort.setAttribute('aria-label', holdingsSortLabel(allocation.priced ? '市值' : '成本'));
      sort.querySelector('[data-sort-arrow]').textContent = holdingsAscending ? '↑' : '↓';
      sort.focus({ preventScroll:true });
    });
  }
  if (page === 'stock-comparison') comparisonPage.bind();
  if (page === 'settings') bindSettingsTabs();
  document.querySelectorAll('select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"])').forEach(control => {
    control.classList.add('form-field');
    // Native inputs can match :focus-visible after a pointer click as well.
    control.addEventListener('pointerdown', () => {
      control.setAttribute('data-pointer-focus', '');
    });
    for (const eventName of ['keydown', 'blur']) {
      control.addEventListener(eventName, () => {
        control.removeAttribute('data-pointer-focus');
      });
    }
  });
  bindMobileNavigation();
  bindOverviewBirthMonth();
  document.querySelectorAll('[data-page]').forEach(element => element.onclick = () => {
    navigateToPage(element.dataset.page);
    if (element.dataset.openData != null) document.querySelector('#tab-data')?.click();
  });
  document.querySelector('.brand')?.addEventListener('click', event => { event.preventDefault(); navigateToPage('overview'); });
  document.querySelectorAll('[data-onboarding-action]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.onboardingAction === 'budget') {
      openBudgetFromNavigation(button);
    } else {
      navigateToPage('transactions');
    }
  }));
  document.querySelectorAll('[data-step-action]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.stepAction === 'budget') openBudgetFromNavigation(button);
    else navigateToPage(button.dataset.stepAction);
  }));
  if (page === 'budget') bindBudgetPage();
  if (page === 'retirement-calculator') bindRetirementCalculator();
  bindTrendInteractions();
  bindDividendFilters();
  marketBrowser.bind(document);
  document.querySelector('#marketInfo')?.addEventListener('click', event => {
    const schedule = document.querySelector('#marketSchedule');
    schedule.hidden = !schedule.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!schedule.hidden));
  });
  document.querySelector('#marketSync')?.addEventListener('click',()=>syncMarket()); document.querySelector('#divSync')?.addEventListener('click',()=>syncMarket());
  const imp = () => filePicker('text/csv,.csv', importCsv); document.querySelector('#emptyImport')?.addEventListener('click',imp); document.querySelectorAll('[data-transaction-import]').forEach(button=>button.addEventListener('click',imp));
  document.querySelector('#aiImportGuide')?.addEventListener('click',()=>{ aiImportGuideOpen=true; render(); });
  const closeAiGuide=()=>{ aiImportGuideOpen=false; render(); };
  document.querySelector('#closeAiImportGuide')?.addEventListener('click',closeAiGuide); document.querySelector('#closeAiImportCancel')?.addEventListener('click',closeAiGuide); document.querySelector('#aiImportBackdrop')?.addEventListener('click',event=>{ if(event.target===event.currentTarget) closeAiGuide(); }); document.querySelector('#copyAiImportPrompt')?.addEventListener('click',copyAiImportPrompt);
  document.querySelectorAll('[data-add-transaction]').forEach(button => button.addEventListener('click', openTransactionModal));
  document.querySelector('#closeTransactionModal')?.addEventListener('click', closeTransactionModal);
  document.querySelector('#cancelTransaction')?.addEventListener('click', closeTransactionModal);
  document.querySelector('#transactionModalBackdrop')?.addEventListener('click', event => { if (event.target === event.currentTarget) closeTransactionModal(); });
  document.querySelector('#transactionType')?.addEventListener('change', updateTransactionPriceField);
  document.querySelectorAll('#transactionForm input').forEach(input=>input.addEventListener('input',()=>{input.removeAttribute('aria-invalid');updateTransactionCostPreview();}));
  document.querySelector('#transactionForm')?.addEventListener('submit', uiAction(saveManualTransaction));
  if (transactionModalOpen) { updateTransactionPriceField(); stockSearch.bind(); void stockSearch.ensureCatalog(); }
  const editedId = transactionEditId;
  const activeDialog=document.querySelector(transactionModalOpen?'#transactionModalBackdrop [role="dialog"]':'#aiImportBackdrop [role="dialog"]');
  bindDialogFocus(activeDialog,transactionModalOpen?{
    onClose:closeTransactionModal,
    initialFocus:'#transactionSymbol',
    returnFocus:() => focusTransactionTrigger(editedId),
  }:{onClose:closeAiGuide,initialFocus:'#copyAiImportPrompt',returnFocus:()=>document.querySelector('#aiImportGuide')?.focus({preventScroll:true})});
  document.querySelectorAll('[data-delete-group]').forEach(button => button.addEventListener('click', uiAction(async () => {
    const symbol = button.dataset.deleteGroup;
    const rows = transactionsBySymbol(transactions).get(symbol)?.rows || [];
    const stockName = cacheFor(symbol)?.name?.trim();
    const stockLabel = stockName || symbol;
    const stockDetail = stockName ? `股票代號：${symbol}` : '';
    if (!rows.length || !await confirmDestructive({title:`刪除「${stockLabel}」全部交易？`,description:'整個股票群組的交易紀錄都會被移除。',details:[stockDetail, `共 ${rows.length} 筆交易紀錄。`, '刪除後可在 10 秒內復原。'].filter(Boolean),confirmLabel:'刪除整個群組'})) return;
    button.disabled = true;
    await transactionRepository.removeMany(rows.map(transaction => transaction.id));
    stageTransactionsForUndo(rows);
    await load();
    toast(`已刪除 ${stockName ? `${stockName}（${symbol}）` : symbol} 群組的 ${rows.length} 筆交易紀錄`);
  })));
  document.querySelector('#undoTransactionDelete')?.addEventListener('click', uiAction(restoreDeletedTransactions));
  document.querySelectorAll('[data-buffer-rate]').forEach(button=>button.addEventListener('click',uiAction(()=>setBudgetBuffer(button.dataset.bufferRate))));
  document.querySelector('#customBufferRate')?.addEventListener('change',uiAction(event=>setBudgetBuffer(event.target.value)));
  const budgetTargetControl = document.querySelector('#budgetTargetMode');
  budgetTargetControl?.addEventListener('change',uiAction(event=>setBudgetTargetMode(event.target.value)));
  const captureChartSettings = () => {
    const tooltipInput=document.querySelector('#trendTooltipEventLimit');
    const intervalInput=document.querySelector('#gainMilestoneInterval');
    if(!tooltipInput || tooltipInput.value==='' || !intervalInput || intervalInput.value==='')return null;
    return {
      trendTooltipEventLimit:normaliseTrendTooltipEventLimit(tooltipInput.value),
      showTotalAsset:document.querySelector('#showTotalAsset').checked,
      showTotalReturn:document.querySelector('#showTotalReturn').checked,
      gainMilestoneInterval:normaliseGainMilestoneInterval(Number(intervalInput.value)*10000),
      ...Object.fromEntries(TREND_EVENT_MARKER_SETTINGS.map(({id})=>[id,document.querySelector(`#${id}`).checked])),
    };
  };
  const scheduleSettingsSave = (immediate=false) => {
    if(dataMaintenance)return;
    const snapshot=captureChartSettings();if(!snapshot)return;
    const status=document.querySelector('#settingsSaveStatus');
    if(status)status.textContent='正在自動儲存…';
    chartSettingsAutosave.schedule(snapshot,()=>{if(status?.isConnected)status.textContent='已自動儲存';});
    if (cloudUser) updateAccountSaveState(accountSaveState);
    if(immediate)void chartSettingsAutosave.flush();
  };
  document.querySelectorAll('[data-setting-control]').forEach(control=>{
    control.addEventListener('change',()=>{
      if (control.type === 'number') {
        if (control.value === '') control.value = control.defaultValue;
        control.value = control.id === 'gainMilestoneInterval'
          ? normaliseGainMilestoneInterval(Number(control.value) * 10000) / 10000
          : normaliseTrendTooltipEventLimit(control.value);
        control.defaultValue = control.value;
      }
      scheduleSettingsSave(true);
      if(control.id==='showTotalReturn'){
        const interval=document.querySelector('#gainMilestoneInterval');
        setNumberDisabled(interval, !control.checked);
        interval.closest('label')?.classList.toggle('is-disabled',!control.checked);
      }
    });
    if(control.type==='number')control.addEventListener('input',()=>scheduleSettingsSave());
  });
  addNumberSteppers();
  document.querySelector('#backup')?.addEventListener('click', uiAction(backup, '無法匯出備份', '重試匯出'));
  document.querySelector('#restore')?.addEventListener('change', e => restore(e.target.files[0]));
  bindClearButton('clearMarket', {
    title:'清除市場快取？', description:'價格與配息快取會被移除，且不會立刻自動重抓。',
    details:['交易紀錄與退休規劃不會受到影響。','可稍後手動同步，否則等下一個 17:30 排程更新。'],
    confirmLabel:'清除快取',
  }, async () => {
    const pausedUntil = nextMarketBoundary().toISOString();
    await marketCacheRepository.clear();
    marketCaches = [];
    await saveMarketSyncState({lastSuccessfulMarketSyncDate:null, lastMarketSyncAttemptDate:null, marketAutoSyncPausedUntil:pausedUntil});
    await load();
    toast('市場快取已清除；自動重建暫停至下次排程');
  }, {discardSettings:false});
  bindClearButton('clearAll', {
    title:'清除全部個人資料？',
    description:cloudUser ? '這會永久刪除目前登入帳號的投資與退休規劃資料，其他裝置也會受到影響。' : '這會永久刪除目前瀏覽器中的投資與退休規劃資料。',
    details:['包含交易、退休規劃、試算設定與市場快取。','此操作無法復原，建議先匯出備份。'],
    confirmLabel:'永久清除',
  }, async () => {
    const outcome = await replaceBrowserData({});
    settingsStore.replace(createDefaultSettings());
    budgetPlans = []; budgetItems = []; transactions = []; marketCaches = [];
    clearUndoHistory();
    await load();
    showReplacementOutcome(outcome, cloudUser ? '帳號個人資料已清除' : '本機個人資料已清除');
  });
}

function bindClearButton(id, confirmation, action, options) {
  const button = document.querySelector('#' + id);
  if (!button) return;
  async function run(expectedRevision) {
    if (!button.isConnected || button.disabled || dataMaintenance || expectedRevision !== dataRevision) return;
    button.disabled = true;
    let revision = expectedRevision;
    try {
      if (!await confirmDestructive(confirmation)) return;
      if (!button.isConnected || dataMaintenance || revision !== dataRevision) return;
      const operation = replaceDataSafely(action, options);
      // The replacement starts a new revision before its first await.
      revision = dataRevision;
      await operation;
    } catch (error) {
      if (button.isConnected && revision === dataRevision) {
        reportOperationError(error, '無法' + confirmation.title.replace('？',''), () => run(revision), '重試清除');
      }
    } finally {
      button.disabled = false;
    }
  }
  button.addEventListener('click', () => run(dataRevision));
}
function filePicker(accept, callback) {
  const revision = dataRevision;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.onchange = () => {
    if (input.files[0] && revision === dataRevision && !dataMaintenance) void callback(input.files[0]);
  };
  input.click();
}
async function copyAiImportPrompt() {
  const prompt=aiImportPrompt();
  try { await navigator.clipboard.writeText(prompt); }
  catch { const input=document.querySelector('#aiImportPrompt'); input?.select(); document.execCommand('copy'); input?.setSelectionRange(0,0); }
  toast('AI 整理指令已複製');
}
async function importCsv(file) {
  if (dataMaintenance) return;
  const generation = personalCommands.generation;
  const isCurrent = () => !dataMaintenance && generation === personalCommands.generation;
  try {
    const result = await importTransactions(() => file.text(), generation);
    if (!result || !isCurrent()) return;
    if (result.duplicate) { toast('這份 CSV 已匯入過，本次沒有重複新增'); return; }
    const completed = await load({ announceOnboardingCompletion:true });
    if (isCurrent() && !completed) toast(`已匯入 ${result.count} 筆交易${result.skipped ? `，略過 ${result.skipped} 筆錯誤` : ''}`);
  } catch (error) {
    if (isCurrent()) reportOperationError(error, '無法匯入 CSV', () => isCurrent() && importCsv(file));
  }
}

function focusTransactionTrigger(editedId) {
  if (page !== 'transactions' || transactionModalOpen) return;
  const row = editedId && transactions.find(item => recordKey(item.id) === editedId);
  const group = row && [...document.querySelectorAll('[data-holding]')].find(el => el.dataset.holding === row.symbol);
  const focus = () => {
    const trigger = group && [...group.querySelectorAll('[data-edit-transaction]')]
      .find(button => button.dataset.editTransaction === editedId);
    (trigger || document.querySelector('[data-add-transaction]'))?.focus({ preventScroll:true });
  };
  // Changing the symbol can move the edited row into an unrendered table.
  if (group && !group.open) {
    group.addEventListener('toggle', focus, { once:true });
    group.open = true;
  } else focus();
}

function openTransactionModal(id = null) {
  transactionEditId = typeof id === 'string' ? id : null;
  transactionModalOpen = true;
  render();
}
function closeTransactionModal() { formDrafts.discard('transactionForm'); transactionEditId = null; transactionModalOpen = false; render(); }
function setNumberDisabled(input, disabled) {
  if (!input) return;
  input.disabled = disabled;
  input.closest?.('.number-stepper')?.querySelectorAll?.('button').forEach(button => { button.disabled = disabled; });
}
function updateTransactionPriceField() {
  const type = document.querySelector('#transactionType')?.value;
  const price = document.querySelector('#transactionPrice');
  if (!price) return;
  const isStockDividend = type === 'STOCK_DIVIDEND';
  price.required = !isStockDividend;
  setNumberDisabled(price, isStockDividend);
  const fee = document.querySelector('#transactionFee');
  setNumberDisabled(fee, isStockDividend);
  if (fee && isStockDividend) fee.value = '0';
  if (isStockDividend) { price.value = ''; price.placeholder = '配股不需填寫'; }
  else { price.placeholder = '例如：20.50'; }
  updateTransactionCostPreview();
}
function updateTransactionCostPreview() {
  const output=document.querySelector('#transactionCostPreview'),formula=document.querySelector('#transactionCostFormula');
  if(!output||!formula)return;
  const type=document.querySelector('#transactionType')?.value;
  if(type==='STOCK_DIVIDEND'){output.textContent='0 元';formula.textContent='配股不計入取得成本與手續費';return;}
  const quantity=Number(document.querySelector('#transactionQuantity')?.value),price=Number(document.querySelector('#transactionPrice')?.value),fee=Number(document.querySelector('#transactionFee')?.value||0);
  if(!(Number.isFinite(quantity)&&Number.isInteger(quantity)&&quantity>=1&&Number.isFinite(price)&&price>0&&Number.isFinite(fee)&&fee>=0)){output.textContent='請填寫至少 1 股的整數股數與成交價';formula.textContent='股數 × 成交價 ＋ 手續費';return;}
  output.textContent=fmt(quantity*price+fee);
  formula.textContent=`${money.format(quantity)} 股 × ${fmtPerShare(price)}${fee?` ＋ 手續費 ${fmt(fee)}`:''}`;
}
function transactionFormError(message,inputId){const error=document.querySelector('#transactionFormError');if(error){error.hidden=false;error.textContent=message;error.focus();}if(inputId)document.querySelector(`#${inputId}`)?.setAttribute('aria-invalid','true');}
async function saveManualTransaction(event) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const date = String(data.get('date') || '');
  const symbolQuery = String(data.get('symbol') || '').trim();
  const stock = stockSearch.resolve(symbolQuery);
  const symbol = (stock?.symbol || symbolQuery).toUpperCase();
  const acquisitionType = String(data.get('acquisitionType') || '');
  const quantity = Number(data.get('quantity'));
  const price = acquisitionType === 'STOCK_DIVIDEND' ? null : Number(data.get('price'));
  const fee = acquisitionType === 'STOCK_DIVIDEND' ? 0 : Number(data.get('fee'));
  const invalid = validateTransactionFields({date,symbol,acquisitionType,quantity,price,fee});
  if (invalid) {
    const messages={date:['請填寫有效的交易日期。','transactionDate'],symbol:['請從搜尋結果選擇股票，或輸入有效的股票代號。','transactionSymbol'],acquisitionType:['請選擇有效的取得方式。','transactionType'],quantity:['台股股數須為至少 1 股的整數。','transactionQuantity'],price:['成交價必須是大於 0 的有限數字。','transactionPrice'],fee:['手續費不得小於 0。','transactionFee']};
    return transactionFormError(...messages[invalid.field]);
  }
  const existing=transactions.find(row => recordKey(row.id) === transactionEditId),record={ id:existing?.id||uid(), date, symbol, quantity, price, fee, acquisitionType, importBatchId:existing?.importBatchId??null, importFileFingerprint:existing?.importFileFingerprint??null, sourceRowNumber:existing?.sourceRowNumber??null, createdAt:existing?.createdAt||new Date().toISOString() };
  await transactionRepository.save(record);
  formDrafts.discard('transactionForm');
  transactionEditId = null;
  transactionModalOpen = false;
  const onboardingCompleted=await load({ announceOnboardingCompletion:true });
  if(!onboardingCompleted)toast(`${existing?'已更新':'已新增'} ${symbol} 的交易紀錄`);
}
function download(content,name,type) { const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([content],{type})); a.download=name; a.click(); URL.revokeObjectURL(a.href); }
function downloadBackup(data, prefix) {
  const payload = createBackup(data, { asOfMonth:currentYearMonth(), exportedAt:new Date().toISOString() });
  download(JSON.stringify(payload, null, 2), `${prefix}-${today()}.json`, 'application/json');
}
async function backup() {
  if (dataMaintenance) return;
  const generation = personalCommands.generation;
  await personalCommands.whenIdle();
  await waitForPersonalWrites();
  await loadQueue;
  const saved = await Promise.all([chartSettingsAutosave.flush(), projectionAutosave.flush()]);
  if (saved.includes(false)) return;
  await settingsStore.whenIdle();
  const data = await readPersonalBackup();
  if (dataMaintenance || generation !== personalCommands.generation) return;
  downloadBackup(data, 'stock-portfolio-backup');
  const notice = document.querySelector('#operationError');
  if (notice?.dataset.operation === 'backup') notice.remove();
  toast('備份檔已下載');
}
function showReplacementOutcome(outcome, message) {
  toast(message);
  if (!outcome?.cacheError) return;
  const revision = dataRevision;
  async function retry() {
    if (revision !== dataRevision) return;
    try { await marketCacheRepository.clear(); await load(); toast('本機行情快取已清除'); }
    catch (error) { reportOperationError(error, '帳號資料已更新，本機行情快取尚未清除', retry); }
  }
  reportOperationError(outcome.cacheError, '帳號資料已更新，本機行情快取尚未清除', retry);
}

async function restore(file) {
  let revision = dataRevision;
  try {
    const data=readBackupPayload(JSON.parse(await file.text()),BACKUP_SCHEMA_VERSION,Object.keys(ACQUISITIONS));
    if (revision !== dataRevision || dataMaintenance) return;
    if(!await confirmDestructive({title:'以備份覆蓋目前資料？',description:cloudUser?'備份會取代目前登入帳號的資料，其他裝置重新載入後也會套用。':'目前瀏覽器中的資料會先被清除，再還原備份內容。',details:[`備份含 ${data.transactions.length} 筆交易紀錄。`,'建議先匯出目前資料，以免遺失。'],confirmLabel:'覆蓋並還原'})) return;
    if (revision !== dataRevision || dataMaintenance) return;
    const restoredSettings=normaliseSettings({ ...data.settings, id:'default', monthlyExpenseTarget:0 }, { asOfMonth:currentYearMonth(), resetMarketSync:true });
    await replaceDataSafely(async()=>{
      revision = dataRevision;
      const outcome = await replaceBrowserData({transactions:data.transactions.map(backupTransaction),settings:[restoredSettings],marketCache:[],budgetPlans:data.budgetPlans,budgetItems:data.budgetItems});
      settingsStore.replace(restoredSettings);
      clearUndoHistory();
      await load();
      showReplacementOutcome(outcome, '已還原備份，請重新同步市場資料');
    });
  } catch (error) { reportOperationError(error, '無法還原備份', () => revision === dataRevision && restore(file)); }
}
let cloudSessionStart = null;

async function exportLocalAccountBackup() {
  downloadBackup(await readLocalPersonalData(), 'stock-local-backup');
}

function startCloudSession() {
  if (cloudSessionStart) return cloudSessionStart;
  cloudSessionStart = (async () => {
    const finishSessionCheck = () => document.documentElement?.classList.remove('checking-session');
    // Section navigation must not replace a bookmarked dashboard hash.
    const navigation = document.querySelector('.home nav');
    if (navigation) navigation.hidden = false;
    for (const button of document.querySelectorAll('.home [data-scroll]')) {
      button.addEventListener('click', () => {
        const target = document.getElementById(button.dataset.scroll);
        if (target.tagName === 'DETAILS') target.open = true;
        target.focus({ preventScroll:true });
        target.scrollIntoView({ block:'center' });
      });
    }
    const backup = document.querySelector('#localBackup');
    if (backup) {
      backup.hidden = false;
      backup.addEventListener('click', uiAction(exportLocalAccountBackup, '無法匯出本機資料'));
    }
    document.querySelector('#retryLogin')?.addEventListener('click', () => location.reload());
    const status = document.querySelector('#loginStatus');
    if (status) status.textContent = '正在確認登入狀態…';
    const showLoginError = error => {
      status.textContent = error.message;
      status.setAttribute('role', 'alert');
      const retry = document.querySelector('#retryLogin');
      if (retry) retry.hidden = false;
    };
    const activate = async (user, initialSnapshot) => {
      cloudUser = user;
      document.title = '存股退休儀表板';
      globalThis.scrollTo?.(0, 0);
      accountStore = createCloudDataStore({
        initialSnapshot,
        request:(path, options) => cloudRequest(path, { ...options, accountId:user.id }),
        onWriteState:updateAccountSaveState,
      });
      useCloudDataStore(accountStore);
      await load();
    };
    try {
      try {
        const session = await readCloudSession();
        await activate(session.user, session.snapshot);
        return;
      } catch (error) {
        if (error.status !== 401) throw error;
      } finally {
        finishSessionCheck();
      }
      const config = await cloudRequest('/api/config');
      await loadGoogleSignIn();
      status.textContent = '登入後，可在不同裝置查看投資紀錄。';
      let loggingIn = false;
      globalThis.google.accounts.id.initialize({
        client_id:config.clientId, nonce:config.nonce, auto_select:false,
        callback:async result => {
          if (loggingIn) return;
          loggingIn = true;
          status.textContent = '正在登入…';
          try {
            const session = await cloudRequest('/api/login', { method:'POST', body:{ credential:result.credential } });
            await activate(session.user);
          } catch (error) {
            showLoginError(error);
            loggingIn = false;
          }
        },
      });
      globalThis.google.accounts.id.renderButton(document.querySelector('#googleSignIn'), { theme:'filled_blue', size:'large', text:'signin_with' });
    } catch (error) {
      showLoginError(error);
    }
  })();
  return cloudSessionStart;
}

async function logoutCloudAccount() {
  if (!cloudUser || dataMaintenance || logoutInProgress) return;
  logoutInProgress = true;
  let started = false;
  const shell = document.querySelector('.shell');
  const previousInert = shell?.inert;
  const logoutButton = document.querySelector('#accountLogout');
  try {
    const draft = unsavedAccountForm();
    if (draft && !await confirmDestructive({
      title:'有尚未儲存的內容',
      description:'交易與生活費表單需要按下儲存才會送出。登出將捨棄這些尚未送出的修改；已儲存的資料會保留。',
      cancelLabel:'返回編輯', confirmLabel:'捨棄並登出',
    })) {
      draft.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')?.focus();
      return;
    }
    started = true;
    dataMaintenance = true;
    dataRevision++;
    personalCommands.invalidate();
    if (shell) shell.inert = true;
    clearTimeout(marketSyncTimer);
    const pending = chartSettingsAutosave.hasPending || projectionAutosave.hasPending || accountSaveState.state === 'saving';
    if (logoutButton) logoutButton.textContent = pending ? '正在儲存設定…' : '正在登出…';
    await marketTask.cancel();
    await comparisonPage.reset();
    await personalCommands.whenIdle();
    await waitForPersonalWrites();
    await loadQueue;
    const saved = await Promise.all([chartSettingsAutosave.flush(), projectionAutosave.flush()]);
    if (saved.includes(false)) throw Object.assign(Error('設定尚未儲存，請重試後再登出'), { status:accountSaveState.error?.status });
    await settingsStore.whenIdle();
    await accountStore.whenIdle();
    if (logoutWriteError) throw logoutWriteError;
    if (logoutButton) logoutButton.textContent = '正在登出…';
    await cloudRequest('/api/logout', { method:'POST', body:{}, accountId:cloudUser.id });
    overviewTrend.dispose();
    holdingTrend?.dispose();
    transactions = [];
    budgetPlans = [];
    budgetItems = [];
    settingsStore.replace(createDefaultSettings());
    clearUndoHistory();
    accountMenuCleanup?.();
    accountMenuCleanup = null;
    root.innerHTML = '<p role="status">已登出，正在重新載入…</p>';
    location.reload();
  } catch (error) {
    if (started) {
      dataMaintenance = false;
      if (shell?.isConnected) shell.inert = Boolean(previousInert);
      updateAccountSaveState({ state:'error', error });
      scheduleMarketSyncCheck();
    }
    throw error;
  } finally {
    logoutInProgress = false;
    logoutWriteError = null;
    if (logoutButton?.isConnected) logoutButton.textContent = '登出';
  }
}

export function startDashboard() {
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){void maybeAutoSyncMarket();scheduleMarketSyncCheck();}});
  window.addEventListener('online',()=>{marketCalendarRetryAfter=null;void maybeAutoSyncMarket();scheduleMarketSyncCheck();});
  window.addEventListener('hashchange',syncPageFromHash);
  let trendResizeFrame = null;
  window.addEventListener('resize', () => {
    if ((!document.querySelector('#assetTrendChart') && !holdingTrend) || trendResizeFrame !== null) return;
    trendResizeFrame = requestAnimationFrame(() => {
      trendResizeFrame = null;
      if (dataMaintenance || (!document.querySelector('#assetTrendChart') && !holdingTrend)) return;
      const focusedId = document.activeElement?.id;
      repaintTrend();
      if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll:true });
    });
  });
  let comparisonResizeFrame = null;
  window.addEventListener('resize', () => {
    if (page !== 'stock-comparison' || comparisonResizeFrame) return;
    comparisonResizeFrame = requestAnimationFrame(() => {
      comparisonResizeFrame = null;
      if (page !== 'stock-comparison' || dataMaintenance) return;
      const focusedId = document.activeElement?.id;
      comparisonPage.resize();
      if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll:true });
    });
  });
  return load();
}
