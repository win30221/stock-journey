import { escapeHtml, fmtPerShare, fmtPerShareNumber, money } from '../lib/format.js';
import { splitAdjustedPrice } from '../domain/splits.js';

function quoteSummary(prices, splits) {
  const [latest, previous] = prices.filter(row => Number.isFinite(Number(row.close)) && Number(row.close) > 0);
  if (!latest) return '<p class="market-empty">尚無可用收盤價</p>';
  const reference = previous && splitAdjustedPrice(previous, splits, latest.date);
  const adjusted = latest.rawClose != null && Number(latest.rawClose) !== Number(latest.close);
  let movement = '';
  if (reference > 0) {
    const change = Number(latest.close) - reference;
    const sign = change > 0 ? '+' : '';
    const tone = change > 0 ? 'positive' : change < 0 ? 'negative' : '';
    movement = `<span class="market-move ${tone}">${sign}${fmtPerShareNumber(change)}（${sign}${(change / reference * 100).toFixed(2)}%）</span>`;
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

function dailyPrices(stock, prices, months, selectedMonth) {
  const [year, month] = selectedMonth ? selectedMonth.split('-') : ['', ''];
  const years = [...new Set(months.map(value => value.slice(0, 4)))];
  const available = months.filter(value => value.startsWith(year)).map(value => value.slice(5));
  const monthRows = selectedMonth ? prices.filter(row => row.date.startsWith(selectedMonth)) : [];
  const splitDates = new Set((stock.splits || []).map(event => event.date));
  const rows = monthRows.map(row => [
    escapeHtml(row.date) + (splitDates.has(row.date) ? '<small class="split-row-note">分割／面額變更</small>' : ''),
    fmtPerShare(row.open), fmtPerShare(row.high), fmtPerShare(row.low),
    `<b>${fmtPerShare(row.close)}</b>`, row.volume == null ? '—' : money.format(row.volume),
  ]);
  return `<section class="panel market-data-table price-data-panel" id="marketPrices" tabindex="-1">
    <div class="market-heading">
      <div><h2>每日價格</h2>
        <p>${selectedMonth ? `${escapeHtml(year)} 年 ${Number(month)} 月共 ${rows.length} 個交易日，顯示未還原價格。` : '此股票尚無價格資料。'}</p>
      </div>
      ${months.length ? `<div class="market-date-picker">
        <label>年份<select id="marketPriceYear">${years.map(y =>
          `<option value="${escapeHtml(y)}" ${y === year ? 'selected' : ''}>${escapeHtml(y)} 年</option>`).join('')}</select></label>
        <label>月份<select id="marketPriceMonth">${available.map(m =>
          `<option value="${escapeHtml(m)}" ${m === month ? 'selected' : ''}>${Number(m)} 月</option>`).join('')}</select></label>
      </div>` : ''}
    </div>
    ${rows.length ? marketTable(`${stock.symbol} ${selectedMonth} 每日價格`, ['日期','開盤','最高','最低','收盤','成交量'], rows)
      : '<p class="market-empty">此月份沒有交易日資料。</p>'}
  </section>`;
}

function dividendHistory(stock, events, state) {
  const rows = events.map(event => [
    escapeHtml(event.exDate || '—'), escapeHtml(event.paymentDate || '—'),
    `<b>${fmtPerShare(event.cash)}</b>`, event.stock ? fmtPerShareNumber(event.stock) : '—',
    escapeHtml(event.announcementDate || '—'),
  ]);
  const empty = state?.dividendReady ? '已檢查，目前沒有配息事件。' : '目前沒有配息紀錄，請參考上方同步狀態。';
  return `<section class="panel market-data-table market-dividends" id="marketDividends" tabindex="-1">
    <div class="market-heading">
      <div><h2>配息事件</h2><p>${escapeHtml(stock.symbol)} · 全部 ${money.format(events.length)} 筆 · FinMind</p></div>
    </div>
    ${rows.length ? marketTable(`${stock.symbol} 配息事件`, ['除息日','發放日','現金股利／股','股票股利','公告日'], rows)
      : `<p class="market-empty">${empty}</p>`}
  </section>`;
}

export function createMarketBrowser({
  marketSyncSummary, marketCacheDisplayRows, isMarketAutoSyncPaused, cacheFor, splitEventDetails,
  getProgress, isSyncing, repaint,
}) {
  let marketSymbol = null;
  let marketPriceMonth = null;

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
    if (!months.includes(marketPriceMonth)) marketPriceMonth = months[0] || null;
    const events = (stock.dividends || [])
      .filter(event => Number(event.cash) > 0 && (event.paymentDate || event.exDate))
      .sort((a, b) => (b.paymentDate || b.exDate).localeCompare(a.paymentDate || a.exDate));
    const errors = state?.errors || stock.syncErrors || [];
    return `<section class="panel market-browser">
      <div class="market-stock-summary">
        <div class="market-stock-picker">
          <div class="market-heading-title"><label for="marketSymbol">查詢股票</label>${stockStatus(state)}</div>
          <select id="marketSymbol">${stocks.map(item =>
            `<option value="${escapeHtml(item.symbol)}" ${item.symbol === marketSymbol ? 'selected' : ''}>${escapeHtml(item.symbol)}${item.name ? ` · ${escapeHtml(item.name)}` : ''}</option>`
          ).join('')}</select>
        </div>
        ${quoteSummary(prices, stock.splits)}
        <div class="market-shortcuts">
          <button type="button" class="secondary" data-market-target="marketPrices">每日價格 <b>${money.format(prices.length)} 筆 ↓</b></button>
          <button type="button" class="secondary" data-market-target="marketDividends">配息事件 <b>${money.format(events.length)} 筆 ↓</b></button>
        </div>
      </div>
      ${errors.length ? `<div class="sync-inline-error" role="alert">
        <b>${escapeHtml(stock.symbol)} 尚有資料未更新</b>
        <span>${errors.map(escapeHtml).join('、')}。既有快取已保留。${state ? '系統會自動重試。' : ''}</span>
      </div>` : ''}
      ${splitEventDetails(stock)}
    </section>
    ${dailyPrices(stock, prices, months, marketPriceMonth)}
    ${dividendHistory(stock, events, state)}`;
  }

  function bind(scope) {
    const refresh = selector => {
      repaint();
      scope.querySelector(selector)?.focus?.({preventScroll:true});
    };
    scope.querySelector('#marketSymbol')?.addEventListener('change', event => {
      marketSymbol = event.target.value;
      marketPriceMonth = null;
      refresh('#marketSymbol');
    });
    scope.querySelector('#marketPriceYear')?.addEventListener('change', event => {
      const dates = (cacheFor(marketSymbol)?.prices || []).map(row => row.date.slice(0, 7));
      marketPriceMonth = dates.filter(month => month.startsWith(event.target.value)).sort().at(-1) || null;
      refresh('#marketPriceYear');
    });
    scope.querySelector('#marketPriceMonth')?.addEventListener('change', event => {
      const year = scope.querySelector('#marketPriceYear')?.value;
      marketPriceMonth = year ? `${year}-${event.target.value}` : null;
      refresh('#marketPriceMonth');
    });
    scope.querySelectorAll?.('[data-market-target]').forEach(button => {
      button.addEventListener('click', () => {
        const panel = scope.querySelector('#' + button.dataset.marketTarget);
        panel.focus({preventScroll:true});
        panel.scrollIntoView({block:'start'});
      });
    });
  }
  return { render, bind };
}
