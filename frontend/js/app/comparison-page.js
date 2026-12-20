import { closeStockOptions, nextStockOption } from './stock-search.js';
import { createCancellableTask } from './async-state.js';
import { calculateStockComparison } from '../domain/comparison.js';
import { normaliseMarketDividends, DIVIDEND_CACHE_VERSION } from '../domain/dividends.js';
import { normaliseSplitEvents } from '../domain/splits.js';
import { escapeHtml } from '../lib/format.js';
import { shiftDate } from '../lib/date.js';

export function createComparisonPage({ stockSearch, fetchData, getCaches, getTargetDate, repaint, isActive, document = globalThis.document }) {
  const task = createCancellableTask();
  const colors = ['var(--blue)', 'var(--trend-price)', 'var(--purple)', 'var(--orange)', 'var(--pink)'];
  let selected = [], start = '', end = '', query = '', error = '', progress = '', result = null, revision = 0;
  let reinvest = false, includeStock = false;
  let draft = null;
  let plotWidth = 1000;
  let sessionCaches = [], hidden = new Set(), activeSuggestion = -1, focusIndex = 0;
  const percent = value => value == null ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
  const colorFor = symbol => colors[selected.findIndex(stock => stock.symbol === symbol) % colors.length];

  function invalidate() {
    revision++;
    result = null;
    error = '';
    void task.cancel().catch(() => { /* This selection has already been discarded. */ });
  }

  function calculationMode() {
    return reinvest ? (includeStock ? 'total' : 'cash') : (includeStock ? 'stock' : 'price');
  }

  function resultLabel() {
    return { price: '累積漲跌幅', cash: '含現金股息再投入報酬', stock: '含配股報酬', total: '含息總報酬' }[result.mode];
  }

  async function setOptions(cash, stock) {
    if (reinvest === cash && includeStock === stock) return;
    const rerun = Boolean(result) || task.busy;
    reinvest = cash;
    includeStock = stock;
    const version = ++revision;
    result = null;
    error = '';
    repaint();
    try { await task.cancel(); } catch { /* The obsolete request cannot update this selection. */ }
    if (version !== revision) return;
    if (rerun) await compare();
    else repaint();
  }

  function suggestions() {
    return stockSearch.suggestions(query).filter(stock => !(draft || selected).some(item => item.symbol === stock.symbol));
  }

  function renderSuggestions() {
    const list = document.querySelector('#comparisonSuggestions');
    const input = document.querySelector('#comparisonQuery');
    if (!list || !input) return;
    const rows = suggestions();
    activeSuggestion = -1;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', String(Boolean(query.trim())));
    list.hidden = !query.trim();
    const status = stockSearch.getStatus();
    list.innerHTML = rows.length ? rows.map((stock, index) => `<button type="button" role="option" aria-selected="false" id="comparisonOption${index}" data-comparison-option="${index}" tabindex="-1"><b>${escapeHtml(stock.symbol)}</b> ${escapeHtml(stock.name)}</button>`).join('') : `<p>${status.status === 'loading' ? '股票清單載入中…' : status.error ? '清單連線失敗，可輸入完整代號後按加入。' : '沒有符合的股票，可輸入完整代號後按加入。'}</p>`;
    list.querySelectorAll('[data-comparison-option]').forEach(button => {
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => add(rows[Number(button.dataset.comparisonOption)]));
    });
  }

  function refreshDraft(message = '') {
    document.querySelector('.comparison-chips').innerHTML = chips(draft);
    document.querySelector('#comparisonEditor .comparison-count').textContent = `${draft.length} / 5`;
    document.querySelector('#draftError').textContent = message;
  }

  function add(stock = stockSearch.resolve(query)) {
    const list = draft || selected;
    if (!stock && /^[0-9]{4,6}[A-Za-z]?$/.test(query.trim())) stock = { symbol:query.trim().toUpperCase(), name:'' };
    let message = '';
    if (!stock) message = '請從搜尋結果選擇股票，或輸入完整股票代號。';
    else if (list.some(item => item.symbol === stock.symbol)) message = '這檔股票已在比較清單。';
    else if (list.length >= 5) message = '最多比較 5 檔股票，請先移除一檔。';
    if (draft) {
      if (!message) {
        draft = [...draft, stock];
        query = '';
        document.querySelector('#comparisonQuery').value = '';
      }
      refreshDraft(message);
      renderSuggestions();
    } else {
      if (!message) {
        invalidate();
        selected = [...selected, stock];
        query = '';
      }
      error = message;
      repaint();
    }
    document.querySelector('#comparisonQuery')?.focus();
  }

  async function compare() {
    if (task.busy) return;
    error = '';
    const target = getTargetDate();
    if (selected.length < 2) error = '請加入至少 2 檔股票。';
    else if (!start || !end || start >= end) error = '結束日期須晚於開始日期。';
    if (error) { repaint(); return; }
    const version = ++revision, stocks = [...selected], from = start, through = end, mode = calculationMode();
    result = null;
    try {
      const pending = task.run(async job => {
        progress = '正在確認分割資料…';
        repaint();
        const splitRows = await fetchData('TaiwanStockSplitPrice', null, null, target, { signal:job.signal });
        job.check();
        const caches = [];
        for (const stock of stocks) {
          progress = `取得 ${stock.symbol} 每日價格${mode !== 'price' ? '與股息' : ''}（${caches.length + 1} / ${stocks.length}）`;
          repaint();
          const cached = [...sessionCaches, ...getCaches()].find(cache => cache.symbol === stock.symbol && cache.priceCoverageFrom <= from && cache.priceCheckedThrough >= through);
          const dividendCache = [...sessionCaches, ...getCaches()].find(cache =>
            cache.symbol === stock.symbol && cache.dividendSchemaVersion === DIVIDEND_CACHE_VERSION &&
            cache.dividendCoverageFrom <= from && cache.dividendCheckedThrough >= target);
          const hasPrice = Boolean(cached && cached.priceCoverageFrom <= from && cached.priceCheckedThrough >= through);
          const hasDiv = Boolean(dividendCache && dividendCache.dividendCheckedThrough >= target);
          const needPrice = !hasPrice;
          const needDiv = mode !== 'price' && !hasDiv;
          const [priceRows, divRows] = await Promise.all([
            needPrice ? fetchData('TaiwanStockPrice', stock.symbol, from, through, { signal:job.signal }) : Promise.resolve(null),
            needDiv ? fetchData('TaiwanStockDividend', stock.symbol, '1990-01-01', '2100-01-01', { signal:job.signal }) : Promise.resolve(null),
          ]);
          job.check();
          const prices = needPrice ? priceRows.map(row => ({ date:row.date, close:Number(row.close) })) : cached.prices;
          const verifiedThrough = prices.reduce((latest, row) => row.date <= through && row.date > latest && Number.isFinite(Number(row.close)) && Number(row.close) > 0 ? row.date : latest, target);
          let dividends = dividendCache?.dividends || [];
          let dividendCoverageFrom = dividendCache?.dividendCoverageFrom || null;
          let dividendCheckedThrough = dividendCache?.dividendCheckedThrough || null;
          if (needDiv) {
            if (!Array.isArray(divRows)) throw Error('股息資料格式錯誤，請重新比較。');
            dividends = normaliseMarketDividends(divRows);
            // Include announced record dates beyond the chart end; filter by ex-date in the domain.
            dividendCoverageFrom = '1990-01-01';
            dividendCheckedThrough = target;
          }
          caches.push({
            symbol: stock.symbol,
            name: stock.name || cached?.name,
            prices,
            priceCoverageFrom: from,
            priceCheckedThrough: through < verifiedThrough ? through : verifiedThrough,
            splits: normaliseSplitEvents(splitRows, stock.symbol, verifiedThrough),
            splitCheckedThrough: verifiedThrough,
            dividends,
            dividendCoverageFrom,
            dividendSchemaVersion:dividendCheckedThrough ? DIVIDEND_CACHE_VERSION : null,
            dividendCheckedThrough,
          });
        }
        job.check();
        if (version !== revision) return;
        result = calculateStockComparison({
          symbols: stocks.map(stock => stock.symbol),
          marketCaches: caches,
          startDate: from,
          endDate: through,
          mode,
        });
        sessionCaches = caches;
        hidden = new Set();
        focusIndex = result.dates.length - 1;
      });
      await pending;
    } catch (failure) {
      if (failure.name !== 'AbortError' && version === revision) error = failure.message || '比較失敗，請稍後重試。';
    } finally {
      progress = '';
      if (isActive()) repaint();
    }
  }

  function seriesPath(values, x, y, floor = null) {
    let path = '', first = -1;
    // Close each filled segment separately to leave missing trading dates blank.
    function finish() {
      if (floor !== null && first !== -1) path += `V${floor}H${x(first)}Z`;
      first = -1;
    }
    values.forEach((value, index) => {
      if (value == null) {
        finish();
        return;
      }
      path += `${first === -1 ? 'M' : 'L'}${x(index)},${y(value)}`;
      if (first === -1) first = index;
    });
    finish();
    return path;
  }

  function sparkline(series) {
    const values = series.values.filter(value => value != null);
    const low = Math.min(...values), high = Math.max(...values);
    const x = index => 100 * index / (series.values.length - 1);
    const y = value => high === low ? 18 : 33 - 30 * (value - low) / (high - low);
    return `<svg class="comparison-spark" aria-hidden="true" viewBox="0 0 100 36" preserveAspectRatio="none">
      <path d="${seriesPath(series.values,x,y)}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }

  function chart() {
    const visible = result.series.filter(series => !hidden.has(series.symbol));
    const values = visible.flatMap(series => series.values.filter(value => value != null));
    const min = Math.min(0, ...values), max = Math.max(0, ...values);
    const targetStep = Math.max(.01, (max - min) / 6);
    const magnitude = 10 ** Math.floor(Math.log10(targetStep));
    const step = [1,2,2.5,5,10].map(value => value * magnitude).find(value => value >= targetStep);
    const low = min === max ? -2 : Math.floor(min / step);
    const high = min === max ? 2 : Math.ceil(max / step);
    const ticks = Array.from({length:high - low + 1}, (_, i) => (low + i) * step);
    plotWidth = Math.max(320, Math.min(1100, (document.querySelector('#main-content')?.clientWidth || 1056) - 80));
    const height = Math.min(365, Math.max(255, plotWidth * .34));
    const bottom = height - 35;
    const last = result.dates.length - 1;
    const x = index => 55 + index / last * (plotWidth - 75);
    const y = value => bottom - (value / step - low) / (high - low) * (bottom - 16);
    const count = Math.min(last, plotWidth < 550 ? 3 : 6);
    const labels = Array.from({length:count+1}, (_, index) => Math.round(index * last / count));
    const longRange = Number(result.actualEnd.slice(0,4)) - Number(result.actualStart.slice(0,4)) > 1;
    return `<div id="comparisonChart" class="comparison-chart" tabindex="0" role="group" aria-label="百分比走勢圖，左右方向鍵查看日期，Home 與 End 跳至起訖日">
      <svg viewBox="0 0 ${plotWidth} ${height}" role="img" aria-label="分割調整後${resultLabel()}，多檔從 0% 開始，下方提供完整資料表">
      ${ticks.map(tick => `<line x1="55" x2="${plotWidth - 20}" y1="${y(tick)}" y2="${y(tick)}" class="${tick ? 'comparison-grid' : 'comparison-zero'}"/><text x="46" y="${y(tick)+4}" text-anchor="end">${Number(tick.toPrecision(4))}%</text>`).join('')}
      ${visible.map((series, i) => {
        const color = colorFor(series.symbol);
        const dash = ['none','8 4','3 4','10 4 2 4','4 2'][selected.findIndex(stock => stock.symbol === series.symbol)];
        return `<linearGradient id="returnFill${i}" x2="0" y2="1">
            <stop stop-color="${color}" stop-opacity=".1"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
          </linearGradient>
          <path d="${seriesPath(series.values,x,y,bottom)}" fill="url(#returnFill${i})"/>
          <path class="comparison-line" style="--dash:${dash}" d="${seriesPath(series.values,x,y)}" fill="none" stroke="${color}" stroke-width="2.3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
          <circle cx="${x(last)}" cy="${y(series.change)}" r="4.6" stroke="var(--card)" stroke-width="2" fill="${color}"/>`;
      }).join('')}
      ${labels.map(index => `<text x="${x(index)}" y="${height-6}" text-anchor="${index === last ? 'end' : 'middle'}">${escapeHtml((longRange ? result.dates[index].slice(0,7) : result.dates[index].slice(5)).replace('-', '/'))}</text>`).join('')}
      <line id="comparisonCursor" x1="${x(focusIndex)}" x2="${x(focusIndex)}" y1="10" y2="${bottom}" class="comparison-cursor" visibility="hidden"/>
      </svg><div id="comparisonFocus" class="comparison-tooltip" role="status" aria-live="polite" hidden>${focusDetails()}</div></div>`;
  }

  function focusDetails() {
    return `<div class="comparison-tooltip-heading"><b>${escapeHtml(result.dates[focusIndex])}</b><small>${resultLabel()}</small></div>${result.series.filter(series => !hidden.has(series.symbol)).map(series => `<div class="comparison-tooltip-row" style="--series-color:${colorFor(series.symbol)}"><span><b>${escapeHtml(series.symbol)}</b><small>${escapeHtml(series.name === series.symbol ? '' : series.name)}</small></span><strong>${percent(series.values[focusIndex])}</strong></div>`).join('')}`;
  }

  function summaryMarkup() {
    const ranking = [...result.series].sort((a, b) => b.change - a.change);
    const label = result.mode === 'price' ? '期間股價變化' : '期間' + resultLabel();
    return `<div class="comparison-summary" role="group" aria-label="${label}，點選卡片顯示或隱藏曲線" style="--count:${ranking.length}">
      ${ranking.map(series => `<button type="button" data-toggle-series="${escapeHtml(series.symbol)}"
        aria-pressed="${!hidden.has(series.symbol)}" title="顯示或隱藏 ${escapeHtml(series.symbol)} 曲線" style="--series-color:${colorFor(series.symbol)}">
        <span class="comparison-summary-label"><b>${escapeHtml(series.symbol)}</b><small>${escapeHtml(series.name === series.symbol ? '' : series.name)}</small></span>
        <span class="comparison-return"><strong>${percent(series.change)}</strong>${ranking.length <= 3 ? sparkline(series) : ''}</span>
        ${series.missing ? `<small>${series.missing} 日缺資料，曲線以缺口顯示</small>` : ''}
      </button>`).join('')}</div>`;
  }

  function rangeStart(key, target) {
    return key === 'year' ? `${target.slice(0, 4)}-01-01` : shiftDate(target, -Number(key));
  }

  function ranges() {
    const target = getTargetDate();
    const periods = [['30','近一月'],['90','近三月'],['365','近一年'],['year','今年以來']];
    return `<div class="comparison-ranges" role="group" aria-label="比較期間">
      ${periods.map(([key,label]) => `<button type="button" data-comparison-range="${key}"
        aria-pressed="${end === target && start === rangeStart(key,target)}">${label}</button>`).join('')}
    </div>`;
  }

  function options() {
    return `<div class="comparison-foot">
      <div class="comparison-options" role="group" aria-label="計算選項">
        <button type="button" id="comparisonReinvest" aria-pressed="${reinvest}">現金股息再投入</button>
        <button type="button" id="comparisonStock" aria-pressed="${includeStock}">計入配股</button>
      </div>
      <button type="button" class="comparison-link" id="comparisonMethod">ⓘ 計算方式</button>
      <dialog class="comparison-dialog" aria-labelledby="methodTitle" id="methodDialog">
        <h2 id="methodTitle">計算方式</h2>
        <p>兩項皆未選取時只比較股價。自動校正已知分割、反分割與面額變更。</p>
        <p>現金股息假設於除息日按收盤價買入小數股，並非實際入帳日交易。配股於除權日增加股數，股票股利每 10 元換算 1 股。</p>
        <p>不含減資、稅費與交易費用。資料來自 FinMind，比較清單僅保留於本次開啟。</p>
        <p>點選報酬卡片可顯示或隱藏曲線。滑鼠移動、點按圖表或使用左右方向鍵查看同日數據。</p>
        <form method="dialog"><button class="secondary">關閉</button></form>
      </dialog></div>`;
  }

  function chips(stocks) {
    return stocks.map((stock,index) => `<button type="button" data-remove-comparison="${escapeHtml(stock.symbol)}"
      style="--series-color:${colors[index]}" aria-label="移除 ${escapeHtml(stock.symbol)} ${escapeHtml(stock.name)}">
      <span></span>${escapeHtml(stock.symbol)} ${escapeHtml(stock.name)} <b aria-hidden="true">×</b></button>`).join('');
  }

  function editor() {
    return `<div class="panel-title">
      <div><h2 id="comparisonTitle">${result ? '編輯比較標的' : '選擇比較標的'}</h2>
        <p>請選擇 2～5 檔股票或 ETF，未持有也能比較。</p></div>
      <span class="comparison-count">${selected.length} / 5</span>
    </div>
    <div class="comparison-picker">
      <div class="comparison-search">
        <label for="comparisonQuery">股票代號或名稱</label>
        <div class="comparison-search-row"><input id="comparisonQuery" value="${escapeHtml(query)}" placeholder="例如 0050、台積電" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="comparisonSuggestions"/>
          <button type="button" class="secondary" id="comparisonAdd">加入</button>
        </div>
        <div id="comparisonSuggestions" class="comparison-suggestions" role="listbox" aria-label="股票搜尋結果" hidden></div>
      </div>
      <div class="comparison-chips">${chips(selected)}</div>
    </div>
    <form id="comparisonForm">
      <div class="comparison-dates">
        <label for="comparisonStart">開始日期<input id="comparisonStart" type="date" value="${start}" required/></label>
        <span aria-hidden="true">—</span>
        <label for="comparisonEnd">結束日期<input id="comparisonEnd" type="date" value="${end}" required/></label>
        ${result ? '' : `<button class="primary" type="submit" ${task.busy ? 'disabled aria-busy="true"' : ''}>${task.busy ? '比較中…' : '開始比較'}</button>`}
      </div>
      ${result ? `<p role="alert" id="draftError"></p><div class="comparison-buttons">
        <button type="button" class="secondary" id="cancelComparison">取消</button>
        <button class="primary" type="submit">套用比較</button></div>` : ranges()}
    </form>`;
  }

  function resultsMarkup() {
    const events = result.series.flatMap(series => series.events.map(event => ({ ...event, symbol:series.symbol })));
    const dividendEvents = result.series.flatMap(series => (series.dividendEvents || []).map(event => ({ ...event, symbol:series.symbol }))).sort((a, b) => a.date.localeCompare(b.date));
    const adjustedRange = result.actualStart !== start || result.actualEnd !== end;
    return `<section class="panel comparison-results">
      <div class="comparison-heading">
        <div><h2>走勢比較</h2><span class="comparison-count">${resultLabel()}</span>
          <p>以共同起始日為 0%，已調整分割。</p></div>
        <button class="primary" id="editComparison"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16 16 4l4 4L8 20H4ZM13 7l4 4"/></svg>編輯標的</button>
      </div>
      <div class="comparison-period">${ranges()}
        <button id="editDates" class="comparison-link" aria-label="自訂比較區間 ${start} 至 ${end}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4"/></svg>
          ${start.replaceAll('-','/')} – ${end.replaceAll('-','/')} ﹀
        </button>
      </div>
      ${adjustedRange ? `<p class="comparison-notice">實際共同區間：${result.actualStart} ～ ${result.actualEnd}。資料尚未更新、休市或上市前無資料的日期不納入比較。</p>` : ''}
      ${summaryMarkup()}${chart()}${options()}
      <dialog class="comparison-dialog" aria-labelledby="comparisonTitle" id="comparisonEditor">${editor()}</dialog>
    </section>
    <section class="panel comparison-history">
      ${events.length ? `<details class="split-events"><summary>期間分割事件（${events.length}）</summary><ul>${events.map(event => `<li>${escapeHtml(event.date)} · ${escapeHtml(event.symbol)} · ${escapeHtml(event.type)} · 股數 × ${Number(event.ratio.toPrecision(8))}</li>`).join('')}</ul></details>` : ''}
      ${dividendEvents.length ? `<details class="dividend-events"><summary>期間股利事件（${dividendEvents.length}）</summary><ul>${dividendEvents.map(event => `<li>${escapeHtml(event.date)} · ${escapeHtml(event.symbol)} · ${event.cash ? `現金 ${event.cash} 元（除息日按收盤價再投入）` : `配股 ${event.stock} 元（除權日增加 ${Number((event.stock / 10).toPrecision(8))} 股／股）`}</li>`).join('')}</ul></details>` : ''}
      <details class="comparison-data"><summary>每日比較數據 <small>${result.dates.length} 天</small></summary><div class="price-table-wrap" tabindex="0" role="region" aria-label="每日比較數據，可橫向捲動"><table><caption>分割調整後 · ${resultLabel()}（%），— 表示缺資料</caption><thead><tr><th>日期</th>${result.series.map(series => `<th>${escapeHtml(series.symbol)}</th>`).join('')}</tr></thead><tbody>${result.dates.map((date, index) => `<tr><th scope="row">${date}</th>${result.series.map(series => `<td>${percent(series.values[index])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details></section>`;
  }

  function render() {
    if (!end && !start) {
      end = getTargetDate();
      start = shiftDate(end, -90);
    }
    if (result) return `<div class="comparison-page">${resultsMarkup()}</div>`;
    return `<div class="comparison-page"><section class="panel comparison-controls">
      ${editor()}
      ${error ? `<p class="operation-error" role="alert">${escapeHtml(error)}</p>` : ''}
      ${progress ? `<p role="status">${escapeHtml(progress)}</p>` : ''}
      ${options()}
    </section></div>`;
  }

  function bind() {
    const input = document.querySelector('#comparisonQuery');
    if (!input) return;
    draft = null;
    input.addEventListener('input', () => { query = input.value; renderSuggestions(); });
    input.addEventListener('focus', renderSuggestions);
    input.addEventListener('blur', () => setTimeout(() => {
      if (document.querySelector('#comparisonQuery') !== input) return;
      const list = document.querySelector('#comparisonSuggestions');
      closeStockOptions(input, list);
      activeSuggestion = -1;
    }, 140));
    input.addEventListener('keydown', event => {
      const rows = suggestions();
      if (['ArrowDown', 'ArrowUp'].includes(event.key) && rows.length) {
        event.preventDefault();
        if (document.querySelector('#comparisonSuggestions')?.hidden) renderSuggestions();
        activeSuggestion = nextStockOption(activeSuggestion, event.key, rows.length);
        document.querySelectorAll('[data-comparison-option]').forEach((button, index) => button.setAttribute('aria-selected', String(index === activeSuggestion)));
        input.setAttribute('aria-activedescendant', `comparisonOption${activeSuggestion}`);
      } else if (event.key === 'Enter' && input.getAttribute('aria-expanded') === 'true') {
        event.preventDefault();
        add(activeSuggestion >= 0 ? rows[activeSuggestion] : undefined);
      } else if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') {
        event.preventDefault();
        closeStockOptions(input, document.querySelector('#comparisonSuggestions'));
        activeSuggestion = -1;
      }
    });
    document.querySelector('#comparisonAdd')?.addEventListener('click', () => add());
    const dialog = document.querySelector('#comparisonEditor');
    function openEditor(datesOnly) {
      draft = [...selected];
      query = '';
      input.value = '';
      dialog.classList.toggle('dates-only', datesOnly);
      document.querySelector('#comparisonTitle').textContent = datesOnly ? '自訂比較區間' : '編輯比較標的';
      document.querySelector('#comparisonStart').value = start;
      document.querySelector('#comparisonEnd').value = end;
      refreshDraft();
      dialog.showModal();
      (datesOnly ? document.querySelector('#comparisonStart') : input).focus();
    }
    document.querySelector('#editComparison')?.addEventListener('click', () => openEditor(false));
    document.querySelector('#editDates')?.addEventListener('click', () => openEditor(true));
    document.querySelector('#cancelComparison')?.addEventListener('click', () => dialog.close());
    dialog?.addEventListener('close', () => {
      if (document.querySelector('#comparisonEditor') !== dialog || dialog.open) return;
      draft = null;
      query = '';
    });
    document.querySelector('#comparisonMethod')?.addEventListener('click', () => document.querySelector('#methodDialog').showModal());
    document.querySelector('.comparison-chips')?.addEventListener('click', event => {
      const button = event.target.closest('[data-remove-comparison]');
      if (!button) return;
      const remaining = (draft || selected).filter(stock => stock.symbol !== button.dataset.removeComparison);
      if (draft) {
        draft = remaining;
        refreshDraft();
      } else {
        invalidate();
        selected = remaining;
        repaint();
      }
      document.querySelector('#comparisonQuery')?.focus();
    });
    for (const [id, set] of [['comparisonStart', value => { start = value; }], ['comparisonEnd', value => { end = value; }]]) {
      document.querySelector(`#${id}`)?.addEventListener('change', event => {
        if (draft) return;
        set(event.target.value);
        invalidate();
        repaint();
        document.querySelector(`#${id}`)?.focus();
      });
    }
    document.querySelectorAll('[data-comparison-range]').forEach(button => button.addEventListener('click', async () => {
      const rerun = Boolean(result) || task.busy;
      end = getTargetDate();
      start = rangeStart(button.dataset.comparisonRange, end);
      const version = ++revision;
      error = '';
      result = null;
      try { await task.cancel(); } catch { /* Superseded request. */ }
      if (version !== revision) return;
      if (rerun) await compare();
      else repaint();
      if (isActive()) document.querySelector(`[data-comparison-range="${button.dataset.comparisonRange}"]`)?.focus({preventScroll:true});
    }));
    document.querySelector('#comparisonForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      if (draft) {
        const from = document.querySelector('#comparisonStart').value;
        const through = document.querySelector('#comparisonEnd').value;
        if (draft.length < 2) return refreshDraft('請加入至少 2 檔股票。');
        if (from >= through) return refreshDraft('結束日期須晚於開始日期。');
        selected = draft;
        start = from;
        end = through;
        query = '';
        draft = null;
        dialog.close();
      }
      await compare();
      if (isActive()) document.querySelector('#editComparison')?.focus();
    });

    for (const id of ['comparisonReinvest', 'comparisonStock']) {
      document.querySelector('#' + id)?.addEventListener('click', async () => {
        await setOptions(id === 'comparisonReinvest' ? !reinvest : reinvest, id === 'comparisonStock' ? !includeStock : includeStock);
        document.querySelector('#' + id)?.focus();
      });
    }
    document.querySelectorAll('[data-toggle-series]').forEach(button => button.addEventListener('click', () => {
      const symbol = button.dataset.toggleSeries;
      if (hidden.has(symbol)) hidden.delete(symbol);
      else if (hidden.size < selected.length - 1) hidden.add(symbol);
      repaint(); document.querySelector(`[data-toggle-series="${symbol}"]`)?.focus();
    }));
    const chartNode = document.querySelector('#comparisonChart');
    const focus = index => {
      focusIndex = Math.max(0, Math.min(result.dates.length - 1, index));
      const cursor = document.querySelector('#comparisonCursor');
      const position = 55 + focusIndex / (result.dates.length - 1) * (plotWidth - 75);
      cursor?.setAttribute('x1', position); cursor?.setAttribute('x2', position);
      const detail = document.querySelector('#comparisonFocus');
      if (detail) {
        detail.innerHTML = focusDetails();
        detail.hidden = false;
        const box = chartNode.getBoundingClientRect();
        const anchor = position / plotWidth * box.width;
        const tooltipWidth = detail.getBoundingClientRect().width;
        const left = anchor + tooltipWidth + 18 > box.width ? anchor - tooltipWidth - 18 : anchor + 18;
        detail.style.left = `${Math.max(4, Math.min(box.width - tooltipWidth - 4, left))}px`;
      }
      cursor?.setAttribute('visibility', 'visible');
    };
    const point = event => { const box = chartNode.getBoundingClientRect(); focus(Math.round(((event.clientX - box.left) / box.width * plotWidth - 55) / (plotWidth - 75) * (result.dates.length - 1))); };
    chartNode?.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') point(event); });
    chartNode?.addEventListener('pointerdown', point);
    chartNode?.addEventListener('focus', () => focus(focusIndex));
    const hideTooltip = () => {
      const tooltip = document.querySelector('#comparisonFocus');
      if (tooltip) tooltip.hidden = true;
      document.querySelector('#comparisonCursor')?.setAttribute('visibility', 'hidden');
    };
    chartNode?.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') hideTooltip(); });
    chartNode?.addEventListener('blur', hideTooltip);
    chartNode?.addEventListener('keydown', event => {
      if (event.key === 'Escape') { hideTooltip(); return; }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      focus(event.key === 'Home' ? 0 : event.key === 'End' ? result.dates.length - 1 : focusIndex + (event.key === 'ArrowLeft' ? -1 : 1));
    });
    void stockSearch.ensureCatalog().then(() => { if (document.querySelector('#comparisonQuery') === input && document.activeElement === input) renderSuggestions(); });
  }

  return {
    render, bind, compare,
    resize() {
      if (result && !document.querySelector('.comparison-dialog[open]')) repaint();
    },
    getReinvest() { return reinvest; },
    setReinvest(value) { return setOptions(Boolean(value), includeStock); },
    setOptions,
    async reset() {
      revision++;
      await task.cancel();
      draft = null;
      sessionCaches = []; result = null; selected = []; query = ''; error = ''; progress = ''; start = ''; end = ''; reinvest = false; includeStock = false;
    },
  };
}
