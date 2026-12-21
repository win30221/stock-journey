import { escapeHtml } from '../lib/format.js';
import { createStockCatalogIndex, mergeStockCatalogs, normaliseStockCatalog } from '../domain/stock-catalog.js';
import { fetchFinMindData } from '../services/finmind.js';

const STOCK_CATALOG_CACHE_KEY = 'stock-journey-stock-catalog-v1';
const STOCK_CATALOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function nextStockOption(index, key, size) {
  if (!size) return -1;
  if (index < 0) return key === 'ArrowUp' ? size - 1 : 0;
  return Math.max(0, Math.min(size - 1, index + (key === 'ArrowUp' ? -1 : 1)));
}
export function closeStockOptions(input, list) {
  if (list) list.hidden = true;
  input?.setAttribute('aria-expanded', 'false');
  input?.removeAttribute('aria-activedescendant');
}
export function createStockSearch({
  getMarketCaches,
  isTransactionModalOpen,
  document = globalThis.document,
  getStorage = () => globalThis.localStorage,
  fetchData = fetchFinMindData,
} = {}) {
  let stockCatalog = [], stockCatalogStatus = 'idle', stockCatalogError = '';
  let stockIndex = createStockCatalogIndex(stockCatalog);
  let stockCatalogRequest = null, activeStockSuggestion = -1;

  function knownStockCatalog() {
    const cached = getMarketCaches().filter(row => row.name)
      .map(row => ({ symbol:row.symbol, name:row.name, type:row.securityType }));
    return mergeStockCatalogs(cached);
  }

  function readStockCatalogCache() {
    try {
      const cached = JSON.parse(getStorage()?.getItem(STOCK_CATALOG_CACHE_KEY) || 'null');
      if (!cached?.savedAt || Date.now() - new Date(cached.savedAt).getTime() > STOCK_CATALOG_MAX_AGE_MS) return [];
      return normaliseStockCatalog(cached.rows);
    } catch { return []; }
  }

  function saveStockCatalogCache(rows) {
    try {
      getStorage()?.setItem(STOCK_CATALOG_CACHE_KEY, JSON.stringify({ savedAt:new Date().toISOString(), rows }));
    } catch {}
  }

  function setStockCatalog(rows, persist = true, known = knownStockCatalog()) {
    stockCatalog = mergeStockCatalogs(rows, known);
    stockIndex = createStockCatalogIndex(stockCatalog);
    if (persist && stockCatalog.length) saveStockCatalogCache(stockCatalog);
    return stockCatalog;
  }

  async function ensureStockCatalog() {
    if (stockCatalogRequest) return stockCatalogRequest;
    if (stockCatalogStatus === 'ready') return stockCatalog;
    if (!stockCatalog.length) setStockCatalog(readStockCatalogCache(), false);
    stockCatalogStatus = stockCatalog.length ? 'ready' : 'loading';
    refreshStockCombobox();
    stockCatalogRequest = (async () => {
      try {
        const rows = await fetchData('TaiwanStockInfo');
        setStockCatalog(rows);
        stockCatalogStatus = 'ready';
        stockCatalogError = '';
      } catch (error) {
        stockCatalogStatus = stockCatalog.length ? 'ready' : 'error';
        stockCatalogError = error.message || '股票清單載入失敗';
      } finally {
        stockCatalogRequest = null;
        if (isTransactionModalOpen()) refreshStockCombobox();
      }
      return stockCatalog;
    })();
    return stockCatalogRequest;
  }

  function stockSuggestionRows(query) { return stockIndex.suggestions(query); }
  function stockTypeLabel(type) {
    return ({ twse:'上市', tpex:'上櫃', emerging:'興櫃' })[String(type || '').toLowerCase()] || type || '';
  }

  function refreshStockCombobox() {
    const input = document.querySelector('#transactionSymbol');
    updateStockCombobox(input?.value || '', input?.getAttribute('aria-expanded') === 'true');
  }

  function setActiveStockSuggestion(index) {
    const input = document.querySelector('#transactionSymbol');
    const options = [...document.querySelectorAll('[data-stock-suggestion]')];
    if (!input || !options.length) {
      activeStockSuggestion = -1;
      input?.removeAttribute('aria-activedescendant');
      return;
    }
    activeStockSuggestion = Math.max(0, Math.min(index, options.length - 1));
    options.forEach((option, optionIndex) => {
      const active = optionIndex === activeStockSuggestion;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
    });
    const active = options[activeStockSuggestion];
    input.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView?.({ block:'nearest' });
  }

  function closeStockSuggestions() {
    const input = document.querySelector('#transactionSymbol');
    const list = document.querySelector('#transactionStockSuggestions');
    closeStockOptions(input, list);
    activeStockSuggestion = -1;
  }

  function chooseStockSuggestion(stock) {
    const input = document.querySelector('#transactionSymbol');
    const help = document.querySelector('#transactionStockHelp');
    if (!input || !stock) return;
    input.value = stock.symbol;
    input.dispatchEvent(new Event('change', { bubbles:true }));
    input.removeAttribute('aria-invalid');
    if (help) help.textContent = `已選擇 ${stock.name}（${stock.symbol}）`;
    closeStockSuggestions();
    input.focus();
  }

  function updateStockCombobox(query, open = false) {
    const input = document.querySelector('#transactionSymbol');
    const list = document.querySelector('#transactionStockSuggestions');
    const help = document.querySelector('#transactionStockHelp');
    if (!input || !list) return;
    const value = String(query || '').trim(), rows = stockSuggestionRows(value);
    activeStockSuggestion = -1;
    input.removeAttribute('aria-activedescendant');
    if (!value) {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      if (help) help.textContent = stockCatalogStatus === 'loading' ? '正在載入台股代號與名稱…' : '可輸入中文名稱或股票代號搜尋。';
      return;
    }
    if (rows.length) {
      list.innerHTML = rows.map((stock, index) => `<button type="button" role="option" tabindex="-1" id="transactionStockOption${index}" data-stock-suggestion="${index}" aria-selected="false"><b>${escapeHtml(stock.symbol)}</b><span>${escapeHtml(stock.name)}</span>${stock.type ? `<small>${escapeHtml(stockTypeLabel(stock.type))}</small>` : ''}</button>`).join('');
      if (help) help.textContent = stockCatalogStatus === 'loading' ? '先顯示已快取結果；完整清單載入中…' : `找到 ${rows.length} 筆最相關結果。`;
    } else {
      const message = stockCatalogStatus === 'loading' ? '正在載入完整股票清單…'
        : stockCatalogStatus === 'error' ? '完整清單暫時無法載入；你仍可直接輸入股票代號。'
        : '找不到符合的股票；可換個名稱或直接輸入代號。';
      list.innerHTML = `<div class="stock-suggestion-status" role="option" aria-disabled="true">${escapeHtml(message)}</div>`;
      if (help) help.textContent = stockCatalogError && stockCatalogStatus === 'error' ? '股票清單連線失敗，仍可直接輸入代號。' : message;
    }
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    list.querySelectorAll('[data-stock-suggestion]').forEach((option, index) => {
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => chooseStockSuggestion(rows[index]));
    });
  }

  function bindStockCombobox() {
    const input = document.querySelector('#transactionSymbol');
    if (!input) return;
    input.addEventListener('input', () => updateStockCombobox(input.value, true));
    input.addEventListener('focus', () => updateStockCombobox(input.value, true));
    input.addEventListener('keydown', event => {
      const options = [...document.querySelectorAll('[data-stock-suggestion]')];
      if (['ArrowDown', 'ArrowUp'].includes(event.key) && options.length) {
        event.preventDefault();
        if (document.querySelector('#transactionStockSuggestions')?.hidden) updateStockCombobox(input.value, true);
        setActiveStockSuggestion(nextStockOption(activeStockSuggestion, event.key, options.length));
      } else if (event.key === 'Enter' && activeStockSuggestion >= 0) {
        event.preventDefault();
        chooseStockSuggestion(stockSuggestionRows(input.value)[activeStockSuggestion]);
      } else if (event.key === 'Escape' && !document.querySelector('#transactionStockSuggestions')?.hidden) {
        event.preventDefault();
        event.stopPropagation?.();
        closeStockSuggestions();
      }
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (document.querySelector('#transactionSymbol') === input) closeStockSuggestions();
    }, 120));
  }

  return {
    suggestions: stockSuggestionRows,
    getStatus: () => ({ status:stockCatalogStatus, error:stockCatalogError }),
    bind: bindStockCombobox,
    ensureCatalog: ensureStockCatalog,
    setCatalog(rows) {
      const result = setStockCatalog(rows);
      stockCatalogStatus = 'ready';
      stockCatalogError = '';
      if (isTransactionModalOpen()) refreshStockCombobox();
      return result;
    },
    refreshKnownCatalog() {
      const known = knownStockCatalog();
      const changed = known.some(({ symbol, name, type }) => {
        const current = stockIndex.resolve(symbol);
        return current?.symbol !== symbol || current.name !== name || (type && current.type !== type);
      });
      if (changed) setStockCatalog(stockCatalog, false, known);
    },
    resolve(query) { return stockIndex.resolve(query); },
  };
}
