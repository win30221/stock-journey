import { fmt, money } from '../lib/format.js';

const shapes = {
  wallet:'M20 8V5H6a3 3 0 0 0 0 6h15v9H6a3 3 0 0 1-3-3V8m18 6h-4a1.5 1.5 0 0 0 0 3h4',
  pie:'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
  sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  check:'M5 12l5 5 9-10',
  down:'M6 9l6 6 6-6',
  edit:'M15 5l4 4M4 16 17 3l4 4-13 13-5 1Z',
  sort:'M7 4v16M3 8l4-4 4 4m6-4v16m-4-4 4 4 4-4',
  HOUSING:'M3 10l9-7 9 7v11h-7v-7h-4v7H3Z',
  FOOD:'M4 3v5a3 3 0 0 0 6 0V3M7 3v18M19 3q-5 2-5 11h5m0-11v18',
  INSURANCE_TAX:'M12 3l8 3v5q0 6-8 10-8-4-8-10V6ZM8 12l3 3 5-6',
  TRANSPORT:'M3 11l3-6h12l3 6v7H3ZM3 11h18M6 14h2m8 0h2M5 18v2m14-2v2',
  LEISURE:'M21 3q2 2-5 8l2 8-2 2-4-7-5 4v3l-2 1-1-4-3-2 2-1h3l4-5-7-4 2-2 8 3q6-6 8-4Z',
  LEARNING:'M12 6q-5-3-10-2v14q5-1 10 2 5-3 10-2V4q-5-1-10 2v14',
  REPLACEMENT:'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1M11 18h2',
  HEALTHCARE:'M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z',
  FAMILY_SOCIAL:'M12 21 4 13C-2 6 7 0 12 7 17 0 26 6 20 13Z',
  CLOTHING_DAILY:'M8 4q4 5 8 0l6 3-2 5-3-1v10H7V11l-3 1-2-5Z',
};

export function budgetIcon(name) {
  const path = Object.hasOwn(shapes, name) ? shapes[name] : shapes.wallet;
  return `<svg class="budget-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

// Both pages show the uncapped ratio, but the progress bar stops at the goal.
export function dividendCoverage(average, target) {
  const coverage = average != null && target > 0 ? average / target * 100 : null;
  const reached = coverage != null && coverage >= 100;
  const percent = Math.min(coverage ?? 0, 100);
  const nearGoal = coverage != null && !reached && Number(coverage.toFixed(1)) === 100;
  const label = nearGoal ? '&lt;100%' : coverage == null ? '' : `${Number(coverage.toFixed(1))}%`;
  return { coverage, reached, percent, nearGoal, label };
}

function balance(average, target) {
  if (!target) return '尚無支出';
  if (average == null) return '';
  const gap = average - target;
  if (gap === 0) return '剛好達標';
  return `${gap > 0 ? '每月多出' : '每月還差'} ${Math.abs(gap) < 1 ? '不到 1 元' : fmt(Math.abs(gap))}`;
}

const lines = [
  { mode:'NEEDS_ONLY', name:'最低生活線' },
  { mode:'NEEDS_AND_WANTS', name:'理想生活線' },
];

function monthlyGoal(summary, rate, average, pending) {
  const { targetMonthly, targetAnnual, plan } = summary;
  const { reached, percent, label } = dividendCoverage(average, targetMonthly);
  const options = lines.map(({mode,name}) => `<button type="button" data-budget-target="${mode}"
    aria-pressed="${mode === plan.selectedTarget}">${name}</button>`).join('');
  return `<section class="panel budget-total">
    <div class="budget-topline">
      <h2>${budgetIcon('wallet')}退休後每月需要</h2>
      <div class="budget-tabs" role="group" aria-label="覆蓋率比較基準">${options}</div>
    </div>
    <div class="budget-amount"><strong>${money.format(targetMonthly)} <span>元</span></strong>
      <p>每年 ${fmt(targetAnnual)} · 含 ${rate}% 安全緩衝</p>
    </div>
    <div class="budget-coverage${reached ? ' is-reached' : ''}">
      <div class="budget-topline"><span>股息覆蓋率</span><b>${label || '—'}</b></div>
      ${label ? `<div class="blue-progress" aria-hidden="true" style="--covered:${percent}%"><i></i></div>
        <div class="budget-topline"><small>平均月股息 ${fmt(average)}</small><b>${balance(average,targetMonthly)}</b></div>`
        : `<small>${targetMonthly ? pending : '所選生活線尚無啟用的支出'}</small>`}
    </div>
  </section>`;
}

function composition(summary, rate) {
  const { needsAnnual, wantsAnnual, bufferAnnual, targetAnnual, plan } = summary;
  const parts = [
    { key:'need', label:'基本需要', annual:needsAnnual, bucket:'NEED' },
    { key:'want', label:'品質想要', annual:wantsAnnual, bucket:'WANT', excluded:plan.selectedTarget === 'NEEDS_ONLY' },
    { key:'buffer', label:'安全緩衝', annual:bufferAnnual },
  ];
  let offset = 0;
  const segments = [];
  const breakdown = parts.map(({key, label, annual, bucket, excluded}) => {
    const share = targetAnnual && !excluded ? annual / targetAnnual * 100 : 0;
    if (share > 0) {
      segments.push(`<circle class="budget-${key}" cx="60" cy="60" r="50" pathLength="100"
        stroke-dasharray="${share} ${100-share}" stroke-dashoffset="${-offset}"/>`);
      offset += share;
    }
    const action = bucket ? `data-budget-filter="${bucket}"` : 'data-budget-buffer';
    const caption = excluded ? '未計入' : targetAnnual ? `占 ${share.toFixed(1)}%` : '—';
    return `<button type="button" ${action} class="budget-${key}${excluded ? ' is-excluded' : ''}">
      <span class="budget-key">${label}</span><strong>${fmt(annual / 12)}</strong>
      <small${excluded ? ' class="budget-exclusion"' : ''}>${caption}</small></button>`;
  }).join('');
  return `<section class="panel budget-composition">
    <div class="budget-topline"><h2>${budgetIcon('pie')}每月支出占比</h2>
      <button class="text-button" type="button" data-budget-buffer>${budgetIcon('sliders')}緩衝 ${rate}%</button></div>
    <div class="budget-wheel">
      <div class="budget-allocation" aria-hidden="true">
        <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="50"/>${segments.join('')}</svg>
        <div><small>基本需要</small><b>${targetAnnual ? (needsAnnual / targetAnnual * 100).toFixed(1)+'%' : '—'}</b></div>
      </div>
      <div class="budget-breakdown">${breakdown}</div>
    </div>
  </section>`;
}

function compareLines(summary, alternative, average, expanded) {
  const [base, ideal] = summary.plan.selectedTarget === 'NEEDS_ONLY' ? [summary, alternative] : [alternative, summary];
  const difference = ideal.targetAnnual - base.targetAnnual;
  function choice(line, index) {
    const active = line === summary;
    const gap = balance(average, line.targetMonthly);
    return `<button type="button" class="budget-choice" data-budget-target="${lines[index].mode}" aria-pressed="${active}">
      <span><i>${active ? budgetIcon('check') : ''}</i>${lines[index].name}</span>
      <b>${fmt(line.targetMonthly)}</b>
      ${gap ? `<small class="${line.targetMonthly ? average >= line.targetMonthly ? 'surplus' : 'shortfall' : ''}">${gap}</small>` : ''}
    </button>`;
  }
  return `<section class="panel budget-comparison" aria-label="每月生活線比較">
    ${choice(base,0)}
    <details class="budget-difference"${expanded ? ' open' : ''}>
      <summary>每月相差 <b>${fmt(difference / 12)}</b>${budgetIcon('down')}</summary>
      <p>品質想要 ${fmt(ideal.wantsAnnual / 12)} ＋ 額外安全緩衝 ${fmt((ideal.bufferAnnual-base.bufferAnnual)/12)}，每年相差 ${fmt(difference)}。</p>
    </details>
    ${choice(ideal,1)}
  </section>`;
}

export function budgetHighlights(summary, alternative, { average, pending, expanded }) {
  const rate = Number(summary.plan.bufferRateBps || 0) / 100;
  return monthlyGoal(summary, rate, average, pending) + composition(summary, rate)
    + compareLines(summary, alternative, average, expanded);
}
