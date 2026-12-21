import { splitAdjustedPrice } from '../domain/splits.js';
import { escapeHtml, fmtPerShare, fmtPerShareNumber } from '../lib/format.js';

// The cache and the daily table stay in the original share denomination.
export function marketTrendPoints(validPrices, splits) {
  const latest = validPrices[0]?.date;
  return validPrices.slice(0, 30).reverse().map(row => {
    const value = splitAdjustedPrice(row, splits, latest);
    return { date:row.date, value, adjusted:value !== Number(row.close) };
  });
}

function pointText(point) {
  return `${point.date}　${fmtPerShare(point.value)}`;
}

export function renderMarketTrend(points) {
  if (points.length < 2) {
    return points.length ? '<p class="market-empty">累積兩個交易日的收盤價後顯示走勢。</p>' : '';
  }
  const values = points.map(point => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low) * .1 || Math.max(high * .01, .01);
  const min = Math.max(0, low - pad);
  const max = high + pad;
  const last = points.length - 1;
  const path = points.map(({value}, i) =>
    `${i ? 'L' : 'M'}${100 * i / last} ${100 * (max - value) / (max - min)}`).join(' ');
  const ticks = [0, 1, 2, 3, 4];
  const labels = [...new Set(ticks.map(tick => Math.round(last * tick / 4)))];
  const adjusted = points.some(point => point.adjusted);
  const current = pointText(points[last]);
  return `<div class="market-trend">
    <div class="market-heading">
      <h2>近 ${points.length} 個交易日<span> · ${adjusted ? '分割換算收盤價' : '收盤價'}</span></h2>
      <output for="marketCursor" aria-live="off">${escapeHtml(current)}</output>
    </div>
    <div class="market-graph">
      <div class="market-axis" aria-hidden="true">${ticks.map(tick =>
        `<span>${fmtPerShareNumber(max - (max - min) * tick / 4)}</span>`).join('')}</div>
      <div class="market-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="marketFill" x2="0" y2="1">
            <stop stop-color="var(--chart-fill)" stop-opacity=".32"/>
            <stop offset="1" stop-color="var(--chart-fill)" stop-opacity=".015"/>
          </linearGradient></defs>
          ${ticks.map(tick => `<path d="M0 ${tick * 25}H100" stroke="var(--line)" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`).join('')}
          <path d="${path} L100 100 H0 Z" fill="url(#marketFill)"/>
          <path d="${path}" fill="none" stroke="var(--blue)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        </svg>
        <span class="market-point" aria-hidden="true"></span>
        <input id="marketCursor" type="range" min="0" max="${last}" value="${last}" data-low="${min}" data-high="${max}"
          aria-label="逐日查看${adjusted ? '分割換算' : ''}收盤價" aria-valuetext="${escapeHtml(current)}">
      </div>
      <div class="market-dates" aria-hidden="true">${labels.map(i =>
        `<span style="left:${100 * i / last}%">${escapeHtml(points[i].date.slice(5).replace('-', '/'))}</span>`).join('')}</div>
    </div>
    ${adjusted ? '<p>走勢依最新收盤日的股數基準換算，明細保留原始價格。</p>' : ''}
  </div>`;
}

export function bindMarketTrend(scope, points) {
  const input = scope.querySelector('#marketCursor');
  if (!input) return;
  const output = scope.querySelector('.market-trend output');
  const marker = scope.querySelector('.market-point');
  const low = Number(input.dataset.low);
  const high = Number(input.dataset.high);
  const last = points.length - 1;
  function show(index) {
    const point = points[index];
    input.value = index;
    output.textContent = pointText(point);
    input.setAttribute('aria-valuetext', output.textContent);
    marker.style.left = `${index * 100 / last}%`;
    marker.style.setProperty('--point-y', `${100 * (high - point.value) / (high - low)}%`);
  }
  input.addEventListener('input', () => show(input.valueAsNumber));
  input.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    const rect = input.getBoundingClientRect();
    const index = Math.round((event.clientX - rect.left) * last / rect.width);
    show(Math.max(0, Math.min(last, index)));
  });
  input.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse' && !input.matches(':focus-visible')) show(last);
  });
  show(last);
}
