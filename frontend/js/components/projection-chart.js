import { fmt } from '../lib/format.js';

function projectionLinePath(rows, key, maximum, totalCount=rows.length, width=1000, height=250) {
  const left=70,right=24,top=18,bottom=42,plotWidth=width-left-right,plotHeight=height-top-bottom;
  return rows.map((row,index)=>`${index?'L':'M'}${(left+index*plotWidth/Math.max(1,totalCount-1)).toFixed(1)},${(top+plotHeight-Number(row[key])/maximum*plotHeight).toFixed(1)}`).join(' ');
}
function projectionTooltip(row, projection) {
  if (!row) return '';
  const retired=row.phase==='retirement',starting=row.phase==='retirement-start',phase=retired?'退休生活':starting?'開始退休':'累積資產';
  const values=retired
    ? [['本期預估股息',fmt(row.annualDividend)],['賣股提領',fmt(row.fundedWithdrawal)],['實際提領率',row.actualWithdrawalRate?`${(row.actualWithdrawalRate*100).toFixed(1)}%`:'0%'],['未支應缺口',fmt(row.shortfall)]]
    : starting
      ? [['退休起點資產',fmt(row.assets)],['預估年股息',fmt(row.assets*projection.dividendYield)],['賣股提領上限',fmt(row.assets*projection.withdrawalRate)],['退休所需資產',row.targetAssets==null?'—':fmt(row.targetAssets)]]
      : [['本期投入',fmt(row.annualContribution)],['當年月生活費估算',fmt(row.monthlyExpense)],['當年退休目標',fmt(row.targetAssets)]];
  return `<b>${row.year} 年 · ${row.age} 歲</b><strong>預估資產 ${fmt(row.assets)}</strong><small>${phase}${row.periodMonths ? ` · ${row.periodStart} 至 ${row.month}（${row.periodMonths} 個月）` : ''} </small><div>${values.map(([label,value])=>`<span>${label}<em>${value}</em></span>`).join('')}</div>`;
}
function projectionDataTable(projection) {
  return `<details class="chart-data-table"><summary>查看逐年試算明細</summary><div class="chart-data-scroll" tabindex="0" role="region" aria-label="逐年退休試算資料，可捲動"><table><caption>與上方圖表相同的年度推估；金額單位為 TWD。</caption><thead><tr><th scope="col">年份／年齡</th><th scope="col">階段</th><th scope="col">預估資產</th><th scope="col">月生活費</th></tr></thead><tbody>${projection.series.map(row=>`<tr><th scope="row">${row.month}／${row.age} 歲${row.periodMonths ? `（${row.periodMonths} 個月）` : ''}</th><td>${row.phase==='retirement'?'退休生活':row.phase==='retirement-start'?'開始退休':'累積資產'}</td><td>${fmt(row.assets)}</td><td>${fmt(row.monthlyExpense)}</td></tr>`).join('')}</tbody></table></div></details>`;
}
export function projectionChart(projection) {
  const rows=projection.series,targetRows=rows.filter(row=>row.targetAssets!=null),maximum=Math.max(1,...rows.map(row=>row.assets),...targetRows.map(row=>row.targetAssets))*1.08;
  const assetPath=projectionLinePath(rows,'assets',maximum),targetPath=projectionLinePath(targetRows,'targetAssets',maximum,rows.length),retirementIndex=projection.targetAge==null?-1:rows.findIndex(row=>row.age===projection.targetAge),retirementX=retirementIndex<0?null:70+retirementIndex*906/Math.max(1,rows.length-1),initialRow=rows[0];
  const tickRows=rows.map((row,index)=>({row,index})).filter(({row,index})=>index===0||row.age===100||row.age%10===0);
  const ticks=tickRows.map(({row,index})=>{const x=70+index*906/Math.max(1,rows.length-1),anchor=index===0?'start':row.age===100?'end':'middle';return `<text x="${x.toFixed(1)}" y="238" text-anchor="${anchor}">${row.age} 歲</text>`;}).join('');
  const retirementRow=retirementIndex<0?null:rows[retirementIndex],retirementY=retirementRow==null?null:18+190-Number(retirementRow.assets)/maximum*190;
  const retirementMarkup=retirementX==null?'':`<line class="projection-retirement-line" x1="${retirementX.toFixed(1)}" x2="${retirementX.toFixed(1)}" y1="43" y2="208"/><g class="projection-retirement-label" transform="translate(${retirementX.toFixed(1)},18)"><rect x="-25" y="-11" width="50" height="22" rx="11"/><text text-anchor="middle" y="4">可退休</text></g><circle class="projection-retirement-dot" cx="${retirementX.toFixed(1)}" cy="${retirementY.toFixed(1)}" r="5"/>`;
  const retirementLegend=retirementX==null?'':'<span><i class="retirement"></i>開始退休</span>';
  const aria=projection.targetAge==null?`${projection.currentAge} 歲至 100 歲的資產推估，目前條件尚未找到可退休年齡`:`${projection.currentAge} 歲至 100 歲的資產推估，預估最早可在 ${projection.targetAge} 歲退休`;
  return `<div class="projection-chart-head"><div><h2>退休前後資產變化</h2><p>點按圖表或使用左右方向鍵查看年度；也可展開下方明細。</p></div><div class="projection-legend" aria-label="圖例"><span><i></i>預估資產</span><span><i class="target"></i>退休目標</span>${retirementLegend}</div></div><div class="projection-chart-stage" id="projectionRetirementChart" tabindex="0" aria-label="${aria}"><svg class="projection-chart-svg" viewBox="0 0 1000 250" aria-hidden="true"><g class="projection-grid"><line x1="70" x2="976" y1="18" y2="18"/><line x1="70" x2="976" y1="81" y2="81"/><line x1="70" x2="976" y1="145" y2="145"/><line x1="70" x2="976" y1="208" y2="208"/></g>${retirementMarkup}<path class="projection-target-line" d="${targetPath}"/><path class="projection-asset-line" d="${assetPath}"/><g class="projection-chart-focus" id="projectionChartFocus"><line class="projection-crosshair" x1="70" x2="70" y1="18" y2="208"/><circle class="projection-focus-dot" cx="70" cy="208" r="5"/></g><g class="projection-axis">${ticks}<text x="62" y="22" text-anchor="end">${compact(maximum)}</text><text x="62" y="212" text-anchor="end">0</text></g></svg><div class="projection-tooltip" id="projectionTooltip" role="status">${projectionTooltip(initialRow,projection)}</div></div>${projectionDataTable(projection)}`;
}
function compact(value) { return `${(value/10000).toLocaleString('zh-TW',{maximumFractionDigits:value<1000000?0:1})}萬`; }
export function bindProjectionChart(projection, scope=document) {
  const stage=scope.querySelector('#projectionRetirementChart'),focus=scope.querySelector('#projectionChartFocus'),tooltip=scope.querySelector('#projectionTooltip');if(!stage||!focus||!tooltip)return;
  const maximum=Math.max(1,...projection.series.map(row=>row.assets),...projection.series.map(row=>row.targetAssets||0))*1.08;
  const choose=index=>{const safe=Math.max(0,Math.min(projection.series.length-1,Number(index)||0)),row=projection.series[safe],x=70+safe*906/Math.max(1,projection.series.length-1),y=18+190-Number(row.assets)/maximum*190;tooltip.innerHTML=projectionTooltip(row,projection);tooltip.style.left=`${x/10}%`;tooltip.classList.toggle('is-right',x>620);focus.querySelector('line')?.setAttribute('x1',x.toFixed(1));focus.querySelector('line')?.setAttribute('x2',x.toFixed(1));focus.querySelector('circle')?.setAttribute('cx',x.toFixed(1));focus.querySelector('circle')?.setAttribute('cy',y.toFixed(1));focus.classList.add('is-visible');tooltip.classList.add('is-visible');stage.dataset.activeIndex=String(safe);};
  const indexAtClientX=clientX=>{const rect=stage.getBoundingClientRect(),viewX=(clientX-rect.left)/Math.max(1,rect.width)*1000;return Math.round((viewX-70)/906*Math.max(1,projection.series.length-1));};
  stage.addEventListener('pointermove',event=>choose(indexAtClientX(event.clientX)));
  stage.addEventListener('pointerdown',event=>choose(indexAtClientX(event.clientX)));
  stage.addEventListener('pointerleave',()=>{if(matchMedia('(hover: hover)').matches){focus.classList.remove('is-visible');tooltip.classList.remove('is-visible');}});
  stage.addEventListener('focus',()=>choose(stage.dataset.activeIndex||0));
  stage.addEventListener('keydown',event=>{const current=Number(stage.dataset.activeIndex)||0;if(event.key==='ArrowLeft'){event.preventDefault();choose(current-1);}else if(event.key==='ArrowRight'){event.preventDefault();choose(current+1);}else if(event.key==='Home'){event.preventDefault();choose(0);}else if(event.key==='End'){event.preventDefault();choose(projection.series.length-1);}});
  choose(0);
}
export function addProjectionMethodInfo(form) {
  if (!form || form.querySelector('.projection-method')) return;
  const details=document.createElement('details');
  details.className='projection-method';
  details.innerHTML='<summary>試算方式與公式</summary><div><section><b>1. 股息推估</b><p>近 12 個月預估年股息 ＝ Σ（目前持有股數 × 近 12 個月每次現金股利）。</p><p>預估殖利率 ＝ 預估年股息 ÷ 目前可投資資產。</p></section><section><b>2. 生活費與賣股</b><p>生活費缺口 ＝ 當年生活費 − 其他年收入 − 當年預估股息。</p><p>賣股提領上限 ＝ 期初資產 × 賣股提領率上限；實際賣股提領取生活費缺口與上限之中較小的數值。</p></section><section><b>3. 資產變化</b><p>股價成長率 ＝ 年化總報酬率 − 預估殖利率，避免把股息重複算進資產。</p><p>年底資產 ＝ 期初資產 ×（1 ＋ 股價成長率）− 實際賣股提領。</p></section></div>';
  form.querySelector('.projection-auto-save')?.before(details);
}
