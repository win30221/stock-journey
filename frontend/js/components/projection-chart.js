import { fmt } from '../lib/format.js';

function projectionTooltip(row, projection) {
  if (!row) return '';
  const retired=row.phase==='retirement',starting=row.phase==='retirement-start',phase=retired?'退休生活':starting?'開始退休':'累積資產';
  const contribution = row.periodMonths
    ? ['本期投入', fmt(row.annualContribution)]
    : ['預計每月投入', fmt(projection.monthlyContribution)];
  const values=retired
    ? [['本期預估股息',fmt(row.annualDividend)],['賣股提領',fmt(row.fundedWithdrawal)],['實際提領率',row.actualWithdrawalRate?`${(row.actualWithdrawalRate*100).toFixed(1)}%`:'0%'],['未支應缺口',fmt(row.shortfall)]]
    : starting
      ? [['退休起點資產',fmt(row.assets)],['預估年股息',fmt(row.assets*projection.dividendYield)],['賣股提領上限',fmt(row.assets*projection.withdrawalRate)],['退休所需資產',row.targetAssets==null?'—':fmt(row.targetAssets)]]
      : [contribution,['預估月生活費',fmt(row.monthlyExpense)],['當年退休目標',fmt(row.targetAssets)]];
  return `<b>${row.year} 年 · ${row.age} 歲</b><strong>預估資產 ${fmt(row.assets)}</strong><small>${phase}${row.periodMonths ? ` · ${row.periodStart} 至 ${row.month}（${row.periodMonths} 個月）` : ''} </small><div>${values.map(([label,value])=>`<span>${label}<em>${value}</em></span>`).join('')}</div>`;
}
function projectionDataTable(projection) {
  return `<details class="chart-data-table"><summary>查看逐年試算明細</summary><div class="chart-data-scroll" tabindex="0" role="region" aria-label="逐年退休試算資料，可捲動"><table><caption>逐年推估，金額以新台幣計。</caption><thead><tr><th scope="col">年份／年齡</th><th scope="col">階段</th><th scope="col">預估資產</th><th scope="col">月生活費</th></tr></thead><tbody>${projection.series.map(row=>`<tr><th scope="row">${row.month}／${row.age} 歲${row.periodMonths ? `（${row.periodMonths} 個月）` : ''}</th><td>${row.phase==='retirement'?'退休生活':row.phase==='retirement-start'?'開始退休':'累積資產'}</td><td data-label="預估資產">${fmt(row.assets)}</td><td data-label="月生活費">${fmt(row.monthlyExpense)}</td></tr>`).join('')}</tbody></table></div></details>`;
}
export function projectionChart(projection) {
  const found = projection.targetAge != null;
  const aria = `${projection.currentAge} 歲至 100 歲的資產推估，` +
    (found ? `預估最早可在 ${projection.targetAge} 歲退休` : '目前條件尚未找到可退休年齡');
  const hasTarget = projection.series.some((row, i) => i > 0 && row.targetAssets != null);
  return `<div class="projection-chart-head">
    <h2>退休前後資產變化</h2>
    <div class="projection-legend" aria-label="圖例">
      <span><i></i>預估資產</span>
      ${hasTarget ? '<span><i class="target"></i>退休目標</span>' : ''}
      ${found ? '<span><i class="retirement"></i>開始退休</span>' : ''}
    </div>
  </div>
  <p class="projection-instructions" id="projectionHelp">點按曲線或用左右方向鍵查看各年資料。</p>
  <div class="projection-chart-stage" id="projectionRetirementChart" tabindex="0" aria-label="${aria}" aria-describedby="projectionHelp">
    <svg class="projection-chart-svg" aria-hidden="true"></svg>
  </div>
  <div class="projection-year">
    <div class="projection-year-controls">
      <button type="button" class="secondary" data-year-step="-1" aria-label="上一年">‹</button>
      <button type="button" class="secondary" data-year-step="1" aria-label="下一年">›</button>
    </div>
    <div class="projection-tooltip" id="projectionTooltip" role="status">${projectionTooltip(projection.series[0], projection)}</div>
  </div>
  ${projectionDataTable(projection)}`;
}

function compact(value) {
  const [unit, suffix] = value >= 1e12 ? [1e12, '兆'] : value >= 1e8 ? [1e8, '億'] : value >= 1e4 ? [1e4, '萬'] : [1, ''];
  return (value / unit).toLocaleString('zh-TW', { maximumSignificantDigits:3 }) + suffix;
}

// Use pixel coordinates so the labels and hit area stay legible at phone widths.
function drawProjection(svg, rows, width) {
  const top = 38, bottom = 224, right = width - 12;
  const maximum = Math.max(1, ...rows.map(row => Math.max(row.assets, row.targetAssets || 0)));
  const left = Math.max(42, ...[1, .75, .5, .25].map(part => compact(maximum * part).length * 8 + 15));
  const step = (right - left) / Math.max(1, rows.length - 1);
  const x = index => left + index * step;
  const y = value => bottom - value / maximum * (bottom - top);
  const path = key => rows.map((row, i) => {
    if (row[key] == null) return '';
    const command = rows[i - 1]?.[key] == null ? 'M' : 'L';
    return `${command}${x(i).toFixed(1)},${y(row[key]).toFixed(1)}`;
  }).join(' ');
  const grid = [0, .25, .5, .75, 1].map(part => {
    const value = maximum * part;
    return `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}"/>
      <text x="${left - 8}" y="${y(value) + 4}" text-anchor="end">${compact(value)}</text>`;
  }).join('');
  const interval = step * 10 < 52 ? 20 : 10;
  const ticks = rows.map((row, i) => {
    const end = i === rows.length - 1;
    if (i && !end && (row.age % interval || x(i) - left < 56 || right - x(i) < 60)) return '';
    return `<text x="${x(i)}" y="250" text-anchor="${!i ? 'start' : end ? 'end' : 'middle'}">${row.age} 歲</text>`;
  }).join('');
  const start = rows.findIndex(row => row.phase === 'retirement-start');
  const labelX = Math.min(width - 41, Math.max(41, x(start)));
  const retirement = start < 0 ? '' : `<line class="projection-retirement-line" x1="${x(start)}" x2="${x(start)}" y1="28" y2="${bottom}"/>
    <g class="projection-retirement-label" transform="translate(${labelX},14)">
      <rect x="-40" y="-13" width="80" height="26" rx="8"/>
      <text text-anchor="middle" y="4">${rows[start].age} 歲退休</text>
    </g>
    <circle class="projection-retirement-dot" cx="${x(start)}" cy="${y(rows[start].assets)}" r="4"/>`;
  const assets = path('assets');
  svg.setAttribute('viewBox', `0 0 ${width} 260`);
  svg.innerHTML = `<g class="projection-grid">${grid}${ticks}</g>
    <path class="projection-area" d="${assets} L${right},${bottom} L${left},${bottom} Z"/>
    <path class="projection-target-line" d="${path('targetAssets')}"/>
    <path class="projection-asset-line" d="${assets}"/>
    ${retirement}
    <line class="projection-crosshair" y1="${top}" y2="${bottom}"/>
    <circle class="projection-focus-dot" r="5"/>`;
  const line = svg.querySelector('.projection-crosshair');
  const dot = svg.querySelector('.projection-focus-dot');
  return {
    indexAt: offset => Math.round((offset - left) / step),
    mark(index) {
      line.setAttribute('x1', x(index));
      line.setAttribute('x2', x(index));
      dot.setAttribute('cx', x(index));
      dot.setAttribute('cy', y(rows[index].assets));
    },
  };
}

export function bindProjectionChart(projection, scope=document, selected=0) {
  const stage = scope.querySelector('#projectionRetirementChart');
  if (!stage) return;
  const svg = stage.querySelector('svg');
  const tooltip = scope.querySelector('#projectionTooltip');
  const buttons = scope.querySelectorAll('[data-year-step]');
  const rows = projection.series;
  let chart, width, active;
  const choose = index => {
    const next = Math.min(rows.length - 1, Math.max(0, Number(index) || 0));
    if (next === active) return;
    active = next;
    stage.dataset.activeIndex = String(active);
    tooltip.innerHTML = projectionTooltip(rows[active], projection);
    chart.mark(active);
    buttons.forEach(button => {
      const index = active + Number(button.dataset.yearStep);
      button.disabled = index < 0 || index >= rows.length;
    });
  };
  const resize = () => {
    if (width === svg.clientWidth || !svg.clientWidth) return;
    width = svg.clientWidth;
    chart = drawProjection(svg, rows, width);
    if (active == null) choose(selected);
    else chart.mark(active);
  };
  resize();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(svg);
  const point = event => choose(chart.indexAt(event.clientX - svg.getBoundingClientRect().left));
  stage.addEventListener('pointermove', point);
  stage.addEventListener('pointerdown', point);
  stage.addEventListener('keydown', event => {
    const keys = {ArrowLeft:active - 1, ArrowRight:active + 1, Home:0, End:rows.length - 1};
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    choose(keys[event.key]);
  });
  buttons.forEach(button => button.addEventListener('click', () => choose(active + Number(button.dataset.yearStep))));
}

export function addProjectionMethodInfo(form) {
  if (!form || form.querySelector('.projection-method')) return;
  const details=document.createElement('details');
  details.className='projection-method';
  details.innerHTML='<summary>試算方式與公式</summary><div><section><b>1. 股息推估</b><p>近 12 個月預估年股息 ＝ Σ（目前持有股數 × 近 12 個月每次現金股利）。</p><p>預估殖利率 ＝ 預估年股息 ÷ 目前可投資資產。</p></section><section><b>2. 生活費與賣股</b><p>生活費缺口 ＝ 當年生活費 − 其他年收入 − 當年預估股息。</p><p>賣股提領上限 ＝ 期初資產 × 賣股提領率上限。實際賣股提領取生活費缺口與上限之中較小的數值。</p></section><section><b>3. 資產變化</b><p>股價成長率 ＝ 年化總報酬率 − 預估殖利率，避免把股息重複算進資產。</p><p>年底資產 ＝ 期初資產 ×（1 ＋ 股價成長率）− 實際賣股提領。</p></section></div>';
  form.querySelector('.projection-jump')?.before(details);
}
