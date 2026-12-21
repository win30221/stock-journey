import { bindMarketTrend, marketTrendPoints, renderMarketTrend } from '../components/market-trend.js';
import { escapeHtml, fmtPerShare, fmtPerShareNumber, money } from '../lib/format.js';
import { splitAdjustedPrice } from '../domain/splits.js';

function priceMovement(current, previous, splits) {
  const reference = previous && splitAdjustedPrice(previous, splits, current.date);
  if (!(reference > 0)) return null;
  const change = Number(current.close) - reference;
  return {
    change,
    sign:change > 0 ? '+' : '',
    tone:change > 0 ? 'positive' : change < 0 ? 'negative' : '',
    percent:(change / reference * 100).toFixed(2),
  };
}

function quoteSummary(prices, splits) {
  const [latest, previous] = prices;
  if (!latest) return '<p class="market-empty">尚無可用收盤價</p>';
  const move = priceMovement(latest, previous, splits);
  const adjusted = latest.rawClose != null && Number(latest.rawClose) !== Number(latest.close);
  let movement = '';
  if (move) {
    const { sign, change, percent, tone } = move;
    movement = `<span class="market-move ${tone}">${sign}${fmtPerShareNumber(change)}（${sign}${percent}%）</span>`;
  }
  return `<div class="market-quote">
    <p>最新收盤 · ${escapeHtml(latest.date)}${adjusted ? ' · 分割換算' : ''}</p>
    <div><strong>${fmtPerShare(latest.close)}</strong>${movement}</div>
  </div>`;
}

function stockStatus(state) {
  if (!state) return '<span class="sync-chip">無持股・快取保留</span>';
  if (state.errors.length) return '<span class="sync-chip has-error">部分同步失敗</span>';
  if (state.priceReady && state.dividendReady) return '<span class="sync-chip is-ready">已檢查完成</span>';
  return '<span class="sync-chip">等待更新</span>';
}

function marketTable(caption, headings, rows) {
  return `<div class="price-table-wrap"><table aria-label="${escapeHtml(caption)}">
    <thead><tr>${headings.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(values => `<tr>${values.map((value, i) =>
      `<td data-label="${headings[i]}">${value}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

const pageSize = 4;

function dailyPrices(stock, prices, selectedMonth, changes, page, showAll) {
  const selected = selectedMonth ? prices.filter(row => row.date.startsWith(selectedMonth)) : [];
  if (!selected.length) return '<p class="market-empty">此月份沒有交易日資料。</p>';
  const pages = Math.ceil(selected.length / pageSize);
  const current = Math.min(page, pages - 1);
  const rows = showAll ? selected : selected.slice(current * pageSize, (current + 1) * pageSize);
  const splitDates = new Set((stock.splits || []).map(event => event.date));
  return `<div class="price-table-wrap">
    <table aria-label="${escapeHtml(stock.symbol)} ${escapeHtml(selectedMonth)} 每日價格">
      <thead><tr>
        <th scope="col">日期</th><th scope="col">開盤</th><th scope="col">最高</th><th scope="col">最低</th>
        <th scope="col">收盤</th><th scope="col">漲跌幅</th><th scope="col">成交量</th>
        <th scope="col" class="price-expand">明細</th>
      </tr></thead>
      <tbody>${rows.map(row => {
        const change = changes.get(row);
        const pct = change ? `${change.sign}${change.percent}%` : '—';
        const date = escapeHtml(row.date);
        return `<tr>
          <td>${date}${splitDates.has(row.date) ? '<small class="split-row-note">分割／面額變更</small>' : ''}</td>
          <td data-label="開盤">${fmtPerShare(row.open)}</td>
          <td data-label="最高">${fmtPerShare(row.high)}</td>
          <td data-label="最低">${fmtPerShare(row.low)}</td>
          <td><b>${fmtPerShare(row.close)}</b></td>
          <td class="${change?.tone || ''}">${pct}</td>
          <td data-label="成交量">${row.volume == null ? '—' : money.format(row.volume)}</td>
          <td class="price-expand"><button type="button" aria-label="${date} 開高低與成交量" aria-expanded="false">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button></td>
        </tr>`;
      }).join('')}</tbody>
    </table>
  </div>
  <div class="market-pager">
    <span>未還原 · 共 ${selected.length} 筆</span>
    ${pages > 1 ? `<button type="button" id="marketShowAll">${showAll ? '分頁顯示' : '顯示全部'}</button>
      ${showAll ? '' : `<div>
        <button type="button" id="marketPrev" aria-label="上一頁" ${current === 0 ? 'disabled' : ''}>‹</button>
        <span aria-live="polite">${current + 1} / ${pages}</span>
        <button type="button" id="marketNext" aria-label="下一頁" ${current === pages - 1 ? 'disabled' : ''}>›</button>
      </div>`}` : ''}
  </div>`;
}

function selectField(label, id, values, selected, suffix) {
  return `<select id="${id}" aria-label="${label}">${values.map(value =>
    `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${value ? escapeHtml(value) + suffix : '全部年度'}</option>`
  ).join('')}</select>`;
}

function dividendYear(event) {
  return (event.paymentDate || event.exDate).slice(0, 4);
}

function dividendHistory(stock, events, state) {
  const rows = events.map(event => [
    escapeHtml(event.exDate || '—'), escapeHtml(event.paymentDate || '—'),
    `<b>${fmtPerShare(event.cash)}</b>`, event.stock ? fmtPerShareNumber(event.stock) : '—',
    escapeHtml(event.announcementDate || '—'),
  ]);
  const empty = state?.dividendReady ? '已檢查，目前沒有配息事件。' : '目前沒有配息紀錄，請參考上方同步狀態。';
  if (!rows.length) return `<p class="market-empty">${empty}</p>`;
  return marketTable(`${stock.symbol} 配息事件`, ['除息日','發放日','現金股利／股','股票股利','公告日'], rows)
    + `<p class="market-source">FinMind · 共 ${money.format(rows.length)} 筆，依發放年度篩選，未公布發放日則採除息日。</p>`;
}

export function createMarketBrowser({
  marketSyncSummary, marketCacheDisplayRows, isMarketAutoSyncPaused, cacheFor, splitEventDetails,
  getProgress, isSyncing, repaint,
}) {
  let marketSymbol = null;
  let marketPriceMonth = null;
  let trend = [];
  let eventYear = '';
  let showEvents = false;
  let showAll = false;
  let page = 0;

  function emptyMarket(summary) {
    const paused = isMarketAutoSyncPaused();
    const hasHoldings = summary.symbols.length > 0;
    const message = isSyncing() ? '正在建立第一份市場快取。'
      : paused ? '市場快取已手動清除。可立即重新整理，或等下一個 17:30 排程更新。'
      : hasHoldings ? '首次同步完成後就能查詢行情。若同步失敗，請按上方的重新整理按鈕。'
      : '匯入交易後，系統會同步持股的每日價格、配息及分割紀錄。';
    return `<section class="panel market-empty-panel">
      <div class="empty-icon" aria-hidden="true"></div>
      <h2>尚無市場資料</h2>
      <p class="market-empty" role="status">${escapeHtml(getProgress() || message)}</p>
      ${hasHoldings ? '' : '<button type="button" class="secondary" data-page="transactions">前往持股與交易</button>'}
    </section>`;
  }

  function render(summary = marketSyncSummary()) {
    const stocks = marketCacheDisplayRows(summary);
    if (!stocks.length) return emptyMarket(summary);
    const stock = stocks.find(item => item.symbol === marketSymbol) || stocks[0];
    marketSymbol = stock.symbol;
    const state = summary.rows.find(row => row.symbol === marketSymbol);
    const prices = [...(stock.prices || [])].sort((a, b) => b.date.localeCompare(a.date));
    const months = [...new Set(prices.map(row => row.date.slice(0, 7)))];
    if (!months.includes(marketPriceMonth)) {
      marketPriceMonth = months[0] || null;
      page = 0;
    }
    const events = (stock.dividends || [])
      .filter(event => Number(event.cash) > 0 && (event.paymentDate || event.exDate))
      .sort((a, b) => (b.paymentDate || b.exDate).localeCompare(a.paymentDate || a.exDate));
    const valid = prices.filter(row => Number.isFinite(Number(row.close)) && Number(row.close) > 0);
    trend = marketTrendPoints(valid, stock.splits);
    const changes = new Map();
    for (let index = 0; index < valid.length - 1; index++) {
      const row = valid[index];
      if (!row.date.startsWith(marketPriceMonth)) continue;
      changes.set(row, priceMovement(row, valid[index + 1], stock.splits));
    }
    const [year, month] = marketPriceMonth?.split('-') || [];
    const years = [...new Set(months.map(value => value.slice(0, 4)))];
    const available = months.filter(value => value.startsWith(year)).map(value => value.slice(5));
    const eventYears = ['', ...new Set(events.map(dividendYear))];
    if (!eventYears.includes(eventYear)) eventYear = '';
    const filtered = eventYear ? events.filter(event => dividendYear(event) === eventYear) : events;
    const errors = state?.errors || stock.syncErrors || [];
    return `<section class="panel market-browser">
      <div class="market-stock-summary">
        <div class="market-stock-picker">
          <div class="market-heading-title"><label for="marketSymbol">查詢股票</label>${state && summary.state === 'READY' ? '' : stockStatus(state)}</div>
          <select id="marketSymbol">${stocks.map(item =>
            `<option value="${escapeHtml(item.symbol)}" ${item.symbol === marketSymbol ? 'selected' : ''}>${escapeHtml(item.symbol)}${item.name ? ` · ${escapeHtml(item.name)}` : ''}</option>`
          ).join('')}</select>
        </div>
        ${quoteSummary(valid, stock.splits)}
      </div>
      ${errors.length ? `<div class="sync-inline-error" role="alert">
        <b>${escapeHtml(stock.symbol)} 尚有資料未更新</b>
        <span>${errors.map(escapeHtml).join('、')}。既有快取已保留。${state ? '系統會自動重試。' : ''}</span>
      </div>` : ''}
      ${renderMarketTrend(trend)}
      ${splitEventDetails(stock)}
    </section>
    <section class="panel market-data-table">
      <div class="market-heading">
        <div class="market-shortcuts" role="group" aria-label="行情明細">
          <button type="button" data-market-target="marketPrices" aria-controls="marketPrices" aria-pressed="${!showEvents}">每日股價 <span>${money.format(prices.length)}</span></button>
          <button type="button" data-market-target="marketDividends" aria-controls="marketDividends" aria-pressed="${showEvents}">配息紀錄 <span>${money.format(events.length)}</span></button>
        </div>
        ${months.length ? `<div class="market-date-picker" ${showEvents ? 'hidden' : ''}>
          ${selectField('股價年份', 'marketPriceYear', years, year, ' 年')}
          ${selectField('股價月份', 'marketPriceMonth', available, month, ' 月')}
        </div>` : ''}
        ${events.length ? `<div class="market-date-picker" ${showEvents ? '' : 'hidden'}>
          ${selectField('配息發放年度', 'marketEventYear', eventYears, eventYear, ' 年')}
        </div>` : ''}
      </div>
      <div class="price-data-panel" id="marketPrices" ${showEvents ? 'hidden' : ''}>
        ${dailyPrices(stock, prices, marketPriceMonth, changes, page, showAll)}
      </div>
      <div class="market-dividends" id="marketDividends" ${showEvents ? '' : 'hidden'}>
        ${dividendHistory(stock, filtered, state)}
      </div>
    </section>`;
  }

  function bind(scope) {
    bindMarketTrend(scope, trend);
    function refresh(selector) {
      const keepOpen = scope.querySelector('.split-events')?.open && selector !== '#marketSymbol';
      repaint();
      const details = scope.querySelector('.split-events');
      if (details && keepOpen) details.open = true;
      const next = scope.querySelector(selector);
      const target = next?.disabled ? scope.querySelector('.market-pager div button:enabled') : next;
      target?.focus?.({preventScroll:true});
    }
    scope.querySelector('#marketSymbol')?.addEventListener('change', event => {
      marketSymbol = event.target.value;
      marketPriceMonth = null;
      eventYear = '';
      page = 0;
      refresh('#marketSymbol');
    });
    scope.querySelector('#marketPriceYear')?.addEventListener('change', event => {
      const dates = (cacheFor(marketSymbol)?.prices || []).map(row => row.date.slice(0, 7));
      marketPriceMonth = dates.filter(month => month.startsWith(event.target.value)).sort().at(-1) || null;
      page = 0;
      refresh('#marketPriceYear');
    });
    scope.querySelector('#marketPriceMonth')?.addEventListener('change', event => {
      const year = scope.querySelector('#marketPriceYear')?.value;
      marketPriceMonth = year ? `${year}-${event.target.value}` : null;
      page = 0;
      refresh('#marketPriceMonth');
    });
    scope.querySelector('#marketEventYear')?.addEventListener('change', event => {
      eventYear = event.target.value;
      refresh('#marketEventYear');
    });
    scope.querySelectorAll?.('[data-market-target]').forEach(button => {
      button.addEventListener('click', () => {
        showEvents = button.dataset.marketTarget === 'marketDividends';
        refresh(`[data-market-target="${button.dataset.marketTarget}"]`);
      });
    });
    scope.querySelectorAll?.('.price-expand button').forEach(button => {
      button.addEventListener('click', () => {
        const expanded = button.closest('tr').classList.toggle('is-expanded');
        button.setAttribute('aria-expanded', String(expanded));
      });
    });
    scope.querySelector('#marketShowAll')?.addEventListener('click', () => {
      showAll = !showAll;
      page = 0;
      refresh('#marketShowAll');
    });
    for (const [id, step] of [['marketPrev', -1], ['marketNext', 1]]) {
      scope.querySelector('#' + id)?.addEventListener('click', () => {
        page += step;
        refresh('#' + id);
      });
    }
  }
  return { render, bind };
}
