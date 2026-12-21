import { escapeHtml, money } from '../lib/format.js';
import { holdingMarketValue } from '../domain/portfolio.js';

function weightLabel(weight) {
  if (weight == null) return '—';
  if (weight > 0 && weight < .05) return '&lt;0.1%';
  if (weight < 99.999999 && weight >= 99.95) return '&gt;99.9%';
  return weight.toFixed(1) + '%';
}

// Keep the chart and the list on the same basis as the portfolio total.
// Ranking is independent of the user's current sort direction.
export function holdingAllocation({ holdings, market }) {
  const priced = holdings.filter(h => h.last).length;
  const available = priced > 0 && market > 0 && Number.isFinite(market);
  const ranked = holdings.map(h => ({
    symbol:h.symbol, estimated:!h.last, value:holdingMarketValue(h),
  })).sort((a,b) => b.value - a.value || a.symbol.localeCompare(b.symbol));
  const entries = ranked.map((item,index) => {
    const weight = available ? Math.min(100, item.value / market * 100) : null;
    return { ...item, rank:Math.min(index,4), weight, label:weightLabel(weight) };
  });
  const parts = entries.slice(0,5);
  if (entries.length > 5) {
    const rest = entries.slice(4);
    const weight = available ? rest.reduce((sum,item) => sum + item.weight,0) : null;
    parts[4] = { count:rest.length, rank:4, weight, label:weightLabel(weight), estimated:rest.some(item => item.estimated) };
  }
  return { available, priced, parts, bySymbol:new Map(entries.map(item => [item.symbol,item])) };
}

export function allocationPanel(allocation, nameFor) {
  const { available, priced, parts, bySymbol } = allocation;
  const estimated = priced < bySymbol.size;
  let offset = 0;
  const arcs = [];
  const legend = parts.map(part => {
    const { symbol, rank, weight, label, count } = part;
    if (weight > 0) {
      const gap = weight === 100 ? 0 : Math.min(.72, weight * .08);
      arcs.push(`<circle data-slice="${rank}" class="allocation-${rank}" cx="60" cy="60" r="50" pathLength="100"
        stroke-dasharray="${weight-gap} ${100-weight+gap}" stroke-dashoffset="${-offset}"/>`);
      offset += weight;
    }
    const title = count ? `其他 ${money.format(count)} 檔` : escapeHtml(symbol);
    const name = count ? '' : nameFor(symbol);
    const content = `<i class="allocation-dot" aria-hidden="true"></i><span>${title}${name ? ` <span class="allocation-name">${escapeHtml(name)}</span>` : ''}</span>
      <b>${part.estimated && available ? '估 ' : ''}${label}</b>`;
    return count ? `<div class="allocation-key allocation-${rank}">${content}</div>`
      : `<button type="button" class="allocation-key allocation-${rank}" data-allocation-symbol="${escapeHtml(symbol)}"
          aria-expanded="false">${content}</button>`;
  }).join('');
  const basis = !priced ? '待同步收盤價' : !available ? '市值為零' : estimated ? '依估算市值占比' : '依市值占比';
  return `<section class="panel holding-allocation" aria-label="持股配置">
    <div class="allocation-title"><h2><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z"/></svg>持股配置</h2><small>${basis}</small></div>
    <div class="allocation-layout">
      <div class="allocation-ring" aria-hidden="true">
        <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="50"/>${arcs.join('')}</svg>
        <div><small>共持有</small><b>${money.format(bySymbol.size)} 檔</b></div>
      </div>
      <div class="allocation-legend">${legend}</div>
    </div>
  </section>`;
}

export function bindHoldingAllocation(page) {
  const groups = new Map([...page.querySelectorAll('[data-holding]')].map(el => [el.dataset.holding,el]));
  const ring = page.querySelector('.allocation-ring');
  const countLabel = ring.querySelector('b').textContent;
  const keys = [...page.querySelectorAll('[data-allocation-symbol]')];
  const slices = [...ring.querySelectorAll('[data-slice]')];
  function highlight() {
    const open = [...groups.values()].filter(group => group.open);
    const symbol = open.length === 1 ? open[0].dataset.holding : null;
    let active;
    for (const key of keys) {
      const id = key.dataset.allocationSymbol;
      key.setAttribute('aria-expanded', String(!!groups.get(id)?.open));
      if (id === symbol) active = key;
    }
    const index = keys.indexOf(active);
    const slice = slices.find(el => Number(el.dataset.slice) === index);
    for (const el of slices) el.classList.toggle('is-muted', !!slice && el !== slice);
    ring.querySelector('small').textContent = slice ? symbol : '共持有';
    ring.querySelector('b').textContent = slice ? active.querySelector('b').textContent : countLabel;
  }
  for (const key of keys) {
    const group = groups.get(key.dataset.allocationSymbol);
    if (!group) continue;
    key.addEventListener('click', () => {
      group.open = !group.open;
      if (group.open) {
        group.querySelector('summary').focus({preventScroll:true});
        group.querySelector('summary').scrollIntoView({block:'start'});
      }
    });
  }
  for (const group of groups.values()) group.addEventListener('toggle', highlight);
  highlight();
}
