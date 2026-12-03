import { escapeHtml, fmtPerShare, fmtPerShareNumber, money } from '../lib/format.js';
import { lastMarketDate } from '../domain/market.js';
import { splitAdjustedPrice } from '../domain/splits.js';

export function createMarketBrowser({
  marketSyncSummary, marketCacheDisplayRows, isMarketAutoSyncPaused, cacheFor, splitEventDetails,
  getProgress, isSyncing, repaint,
}) {
  let marketSymbol = null;
  let marketPriceMonth = null;

  function render() {
    const syncSummary=marketSyncSummary(), heldRows=new Map(syncSummary.rows.map(row=>[row.symbol,row])), stocks=marketCacheDisplayRows(syncSummary);
    const rows=stocks.map(item=>heldRows.get(item.symbol)||{symbol:item.symbol,cache:item,hasPrice:Boolean(lastMarketDate(item)),priceReady:true,dividendReady:true,errors:item.syncErrors||[],cachedOnly:true});
    if (!stocks.length) { const paused=isMarketAutoSyncPaused();return `<section class="panel market-data-table"><div class="panel-title"><div><p class="eyebrow">公開資料快取</p><h2>市場資料</h2><p>${isSyncing()?'正在建立第一份市場快取。':paused?'市場快取已由你手動清除，目前不會立即自動重建。':'尚未有市場快取；匯入交易後系統會立即同步至最近完整收盤日。'}</p></div></div><p class="market-empty" role="status" aria-live="polite">${escapeHtml(getProgress())||(paused?'可按右上角「同步資料」立即重建；否則會在下一個 17:30 排程更新。':'若自動同步失敗，可使用右上角「同步資料」重試。')}</p></section>`; }
    const stock=stocks.find(item=>item.symbol===marketSymbol) || stocks[0];
    marketSymbol=stock.symbol;
    const prices=[...(stock.prices || [])].sort((a,b)=>b.date.localeCompare(a.date));
    const months=[...new Set(prices.map(row=>row.date.slice(0,7)))].sort().reverse();
    const selectedMonth=months.includes(marketPriceMonth) ? marketPriceMonth : months[0];
    marketPriceMonth=selectedMonth || null;
    const monthRows=selectedMonth ? prices.filter(row=>row.date.startsWith(selectedMonth)) : [];
    const [selectedYear, selectedMonthNumber]=selectedMonth ? selectedMonth.split('-') : ['', ''];
    const years=[...new Set(months.map(month=>month.slice(0,4)))].sort().reverse();
    const availableMonths=months.filter(month=>month.startsWith(selectedYear)).map(month=>month.slice(5));
    const events=[...(stock.dividends || [])].filter(event=>Number(event.cash)>0 && (event.paymentDate || event.exDate)).sort((a,b)=>(b.paymentDate || b.exDate || '').localeCompare(a.paymentDate || a.exDate || ''));
    const latest=prices[0], previous=prices[1], change=latest && previous ? Number(latest.close)-splitAdjustedPrice(previous, stock.splits, latest.date) : null;
    const changeRate=change != null && Number(previous.close) ? change/splitAdjustedPrice(previous, stock.splits, latest.date)*100 : null;
    const selectedState=rows.find(row=>row.symbol===stock.symbol), selectedStatus=selectedState?.cachedOnly?'無持股・快取保留':selectedState?.errors.length?'部分同步失敗':selectedState?.priceReady&&selectedState?.dividendReady?'已檢查完成':'等待更新';
    return `<section class="panel market-browser"><div class="panel-title market-browser-heading"><div><p class="eyebrow">公開資料快取</p><h2>依股票瀏覽市場資料</h2><p>選擇一檔股票後，可一起核對其每日價格與配息事件。</p></div><div class="market-stock-picker"><label for="marketSymbol">股票</label><select id="marketSymbol">${stocks.map(item=>`<option value="${escapeHtml(item.symbol)}" ${item.symbol===stock.symbol?'selected':''}>${escapeHtml(item.symbol)}${item.name ? ` · ${escapeHtml(item.name)}` : ''}</option>`).join('')}</select></div></div><div class="market-stock-summary"><span><b>${escapeHtml(stock.symbol)}</b>${stock.name ? ` ${escapeHtml(stock.name)}` : ''}</span><span>價格 ${money.format(prices.length)} 筆</span><span>配息 ${money.format(events.length)} 筆</span><span class="sync-chip ${selectedState?.errors.length?'has-error':'is-ready'}">${selectedStatus}</span>${latest ? `<span>最新收盤 <b>${fmtPerShare(latest.close)}</b> <small>${escapeHtml(latest.date)}${latest.rawClose != null && Number(latest.rawClose) !== Number(latest.close) ? ' · 分割換算' : ''}</small> <em class="${change >= 0 ? 'positive' : 'negative'}">${change == null ? '' : `${change >= 0 ? '+' : ''}${fmtPerShareNumber(change)}（${changeRate >= 0 ? '+' : ''}${changeRate.toFixed(2)}%）`}</em></span>` : '<span>尚無可用收盤價</span>'}</div>${splitEventDetails(stock)}${selectedState?.errors.length?`<div class="sync-inline-error" role="alert"><b>${escapeHtml(stock.symbol)} 尚有資料未更新</b><span>${selectedState.errors.map(escapeHtml).join('；')}。既有快取已保留，系統會自動重試。</span></div>`:''}</section><section class="panel table-panel market-data-table price-data-panel"><div class="panel-title market-table-heading"><div><h2>每日價格</h2><p>${selectedMonth ? `${escapeHtml(selectedYear)} 年 ${Number(selectedMonthNumber)} 月共 ${monthRows.length} 個交易日；價格為未還原之 OHLC 資料。` : '此股票尚無價格資料。'}</p></div>${months.length ? `<div class="market-date-picker"><label>年份<select id="marketPriceYear">${years.map(year=>`<option value="${escapeHtml(year)}" ${year===selectedYear?'selected':''}>${escapeHtml(year)} 年</option>`).join('')}</select></label><label>月份<select id="marketPriceMonth">${availableMonths.map(month=>`<option value="${escapeHtml(month)}" ${month===selectedMonthNumber?'selected':''}>${Number(month)} 月</option>`).join('')}</select></label></div>` : ''}</div>${monthRows.length ? `<div class="price-table-wrap"><table><thead><tr><th>日期</th><th>開盤</th><th>最高</th><th>最低</th><th>收盤</th><th>成交量</th></tr></thead><tbody>${monthRows.map(row=>`<tr><td>${escapeHtml(row.date)}${(stock.splits||[]).some(event=>event.date===row.date)?'<small class="split-row-note">分割／面額變更</small>':''}</td><td>${fmtPerShare(row.open)}</td><td>${fmtPerShare(row.high)}</td><td>${fmtPerShare(row.low)}</td><td><b>${fmtPerShare(row.close)}</b></td><td>${row.volume == null ? '—' : money.format(row.volume)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="market-empty">此月份沒有交易日資料。</p>`}</section><section class="panel table-panel market-data-table"><div class="panel-title"><div><h2>配息事件</h2><p>${events.length ? `${events.length} 筆 ${escapeHtml(stock.symbol)} 配息事件` : `${escapeHtml(stock.symbol)} 已檢查，目前沒有配息事件`}；資料來源：FinMind。</p></div></div>${events.length ? `<div class="price-table-wrap"><table><thead><tr><th>除息日</th><th>發放日</th><th>現金股利／股</th><th>股票股利</th><th>公告日</th></tr></thead><tbody>${events.map(event=>`<tr><td>${escapeHtml(event.exDate || '—')}</td><td>${escapeHtml(event.paymentDate || '—')}</td><td><b>${fmtPerShare(event.cash)}</b></td><td>${event.stock ? money.format(event.stock) : '—'}</td><td>${escapeHtml(event.announcementDate || '—')}</td></tr>`).join('')}</tbody></table></div>` : `<p class="market-empty">查無配息不等於同步失敗；可由上方同步狀態確認。</p>`}</section>`;
  }

  function bind(scope) {
    scope.querySelector('#marketSymbol')?.addEventListener('change', event => { marketSymbol=event.target.value; marketPriceMonth=null; repaint(); });
    scope.querySelector('#marketPriceYear')?.addEventListener('change', event => { const firstMonth=[...(cacheFor(marketSymbol)?.prices || [])].map(row=>row.date.slice(0,7)).filter(month=>month.startsWith(event.target.value)).sort().reverse()[0]; marketPriceMonth=firstMonth || null; repaint(); });
    scope.querySelector('#marketPriceMonth')?.addEventListener('change', event => { const year=scope.querySelector('#marketPriceYear')?.value; marketPriceMonth=year ? `${year}-${event.target.value}` : null; repaint(); });
  }
  return { render, bind };
}
