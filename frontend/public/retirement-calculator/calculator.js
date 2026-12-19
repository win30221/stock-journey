import { calculateRetirementProjection } from '../../js/domain/retirement.js';
import { today } from '../../js/lib/date.js';
import { fmt, money } from '../../js/lib/format.js';

const byId = id => document.getElementById(id);
const form = byId('conditions');
const inputs = [...form.querySelectorAll('input')];
const analysis = document.querySelector('.analysis');
const stepUp = 5000;
const amount = value => value < 1000000 ? fmt(value)
  : (value / 10000).toLocaleString('zh-TW', { maximumFractionDigits:1 }) + ' 萬元';

function readConditions(currentMonth) {
  const value = id => byId(id).valueAsNumber;
  return {
    currentMonth,
    autoRetirementAge:true,
    currentAge:value('age'),
    currentAssets:value('assets'),
    monthlyContribution:value('contribution'),
    currentMonthlyExpense:value('expense'),
    otherMonthlyIncome:value('income'),
    annualReturnRate:value('returns') / 100,
    inflationRate:value('inflation') / 100,
    dividendYield:value('yield') / 100,
    withdrawalRate:value('withdrawal') / 100,
  };
}

function validate() {
  let first = null;
  for (const input of inputs) {
    const invalid = !input.validity.valid;
    input.setAttribute('aria-invalid', String(invalid));
    if (invalid && !first) first = input;
    input.removeAttribute('aria-describedby');
  }
  if (!first) {
    byId('error').textContent = '';
    return null;
  }
  const label = first.labels[0].firstChild.textContent.trim();
  const unit = first.parentElement.textContent.trim();
  const precision = first.step ? '最多兩位小數' : '請填整數';
  byId('error').textContent = `${label}需介於 ${money.format(first.min)} 到 ${money.format(first.max)} ${unit}，${precision}。`;
  first.setAttribute('aria-describedby', 'error');
  return first;
}

function renderSummary(projection) {
  const answer = byId('answer');
  const timing = byId('timing');
  const age = projection?.targetAge;
  byId('figures').hidden = age == null;
  if (!projection) {
    answer.textContent = '等待輸入';
    timing.textContent = '請先修正試算條件。';
  } else if (age == null) {
    answer.textContent = '尚未達標';
    timing.textContent = '100 歲前尚未找到符合條件的退休年齡。';
  } else {
    answer.innerHTML = `<strong>${age}</strong> 歲`;
    timing.textContent = age === projection.currentAge ? '依目前假設，現在已達標。'
      : `還有 ${projection.yearsToTarget} 年，預估可支應至 100 歲。`;
    byId('balance').textContent = amount(projection.projectedAssets);
    byId('monthly').textContent = fmt(projection.expenseAtTarget);
    byId('remaining').textContent = amount(projection.assetsAtLifeExpectancy);
  }
}

function renderChart({series, currentAge, targetAge, lifeExpectancy}) {
  const maximum = Math.max(1, ...series.map(row => row.assets));
  const x = age => 100 * (age - currentAge) / (lifeExpectancy - currentAge);
  const y = assets => 100 - 100 * assets / maximum;
  const points = series.map(row => `${x(row.age).toFixed(2)},${y(row.assets).toFixed(2)}`).join(' ');
  const start = series.find(row => row.age === targetAge);
  const marker = start ? `
    <div class="marker" style="left:${x(targetAge)}%">
      <span style="transform:translateX(${-x(targetAge)}%)">${targetAge} 歲退休</span>
      <i style="top:${y(start.assets)}%"></i>
    </div>` : '';
  const ticks = [currentAge, Math.round((currentAge + lifeExpectancy) / 2), lifeExpectancy];
  const unit = maximum >= 10000 ? 10000 : 1;
  byId('unit').textContent = unit === 1 ? '單位：元' : '單位：萬元';
  const scale = [maximum, maximum / 2, 0].map(value =>
    (value / unit).toLocaleString('zh-TW', { maximumFractionDigits:maximum / unit < 10 ? 2 : 0 })
  );
  byId('graph').innerHTML = `
    <div class="scale" aria-hidden="true">${scale.map(value => `<span>${value}</span>`).join('')}</div>
    <div class="plot" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
          <stop stop-color="var(--chart-fill)" stop-opacity=".28"/><stop offset="1" stop-color="var(--chart-fill)" stop-opacity=".03"/>
        </linearGradient></defs>
        <polygon points="0,100 ${points} 100,100" fill="url(#fill)"/>
        <polyline points="${points}" fill="none" stroke="var(--blue)" stroke-width="3" vector-effect="non-scaling-stroke"/>
      </svg>
      ${marker}
    </div>
    <div class="ticks" aria-hidden="true">${ticks.map(age => `<span>${age} 歲</span>`).join('')}</div>`;
  document.querySelector('#annual tbody').innerHTML = series.map(row => {
    const stage = row.phase === 'retirement' ? '退休生活' : row.phase === 'retirement-start' ? '開始退休' : '累積資產';
    return `<tr><th scope="row">${row.age} 歲</th><td>${stage}</td><td>${money.format(row.assets)}</td>
      <td>${money.format(row.monthlyExpense)}</td><td>${money.format(row.fundedWithdrawal)}</td></tr>`;
  }).join('');
}

function renderComparison(input, projection) {
  const monthlyContribution = input.monthlyContribution + stepUp;
  const hide = projection.targetAge === input.currentAge || monthlyContribution > Number(byId('contribution').max);
  byId('compare').hidden = hide;
  if (hide) return;
  const next = calculateRetirementProjection({ ...input, monthlyContribution });
  let message = '仍未達標';
  if (next.targetAge != null) {
    const earlier = projection.targetAge == null ? null : projection.targetAge - next.targetAge;
    message = `預估 ${next.targetAge} 歲退休`;
    if (earlier > 0) message += `，提早 ${earlier} 年`;
    if (earlier === 0) message = '預估退休年齡不變';
  }
  byId('comparison').textContent = `每月多投入 ${fmt(stepUp)}，${message}。`;
  byId('apply').setAttribute('aria-label', `套用每月投入 ${fmt(monthlyContribution)}`);
}

function refresh() {
  for (const id of ['assets', 'contribution', 'expense']) {
    const input = byId(id);
    const value = input.valueAsNumber;
    byId(id + 'Hint').textContent = input.validity.valid && value >= 10000
      ? `${Number((value / 10000).toFixed(4)).toLocaleString('zh-TW', { maximumFractionDigits:4 })} 萬元`
      : '';
  }
  const invalid = validate();
  analysis.hidden = Boolean(invalid);
  if (invalid) {
    byId('rates').textContent = '';
    renderSummary(null);
    return invalid;
  }
  const input = readConditions(today().slice(0,7));
  const projection = calculateRetirementProjection(input);
  byId('rates').textContent = `總報酬 ${byId('returns').value}%（含股息 ${byId('yield').value}%）・通膨 ${byId('inflation').value}%・賣股上限 ${byId('withdrawal').value}%・其他月收入 ${fmt(input.otherMonthlyIncome)}`;
  renderSummary(projection);
  renderChart(projection);
  renderComparison(input, projection);
  return null;
}

function showResult() {
  const invalid = refresh();
  if (invalid) {
    if (invalid.closest('details')) byId('assumptions').open = true;
    invalid.focus();
    return;
  }
  const result = byId('results');
  result.focus({ preventScroll:true });
  result.scrollIntoView({ block:'nearest' });
}

form.addEventListener('input', refresh);
form.addEventListener('submit', event => {
  event.preventDefault();
  showResult();
});
form.querySelector('.reset').addEventListener('click', () => {
  form.reset();
  refresh();
});
byId('apply').addEventListener('click', () => {
  byId('contribution').value = byId('contribution').valueAsNumber + stepUp;
  showResult();
});
form.querySelector('[type="submit"]').disabled = false;
refresh();
