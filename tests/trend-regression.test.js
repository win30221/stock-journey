const assert=require('node:assert/strict');
const test=require('node:test');
const {createAppFixture}=require('./support/app-fixture.cjs');

for (const frequency of ['day', 'month']) {
  test(`${frequency} chart includes newly synced dates without changing options`, t => {
    const f = createAppFixture(t);
    f.run(`
      page='overview';
      transactions=[{id:'t',date:'2026-08-03',symbol:'0050',quantity:10,price:100,fee:0,acquisitionType:'MANUAL_BUY'}];
      marketCaches=[{symbol:'0050',prices:[{date:'2026-08-03',close:100},{date:'2026-08-31',close:110}],dividends:[]}];
      trendState.frequency='${frequency}';
      trendState.range='all';
      render();
    `);
    const before = f.nodes.get('#root').innerHTML;
    f.run(`
      marketCaches=[{...marketCaches[0],prices:[...marketCaches[0].prices,{date:'2026-09-04',close:120}]}];
      refreshMarketView();
    `);
    assert.equal(f.run('overviewTrend.trendSelection().points.at(-1).market'), 1200);
    assert.equal(f.run('overviewTrend.trendSelection().end'), f.run('overviewTrend.trendSeries().length-1'));
    assert.notEqual(f.nodes.get('#root').innerHTML, before);
    assert.match(f.nodes.get('#root').innerHTML, frequency === 'day' ? /2026\/09\/04/ : /2026 年 09 月/);
  });
}

test('preset ranges roll forward with new data while custom ranges stay selected', t => {
  const f = createAppFixture(t);
  f.run("trendState={frequency:'day',range:'1m',start:null,end:null};");
  const old = [{date:'2026-07-03'}, {date:'2026-08-03'}, {date:'2026-08-31'}];
  f.context.rows = old;
  f.run('overviewTrend.trendSelection(rows)');
  f.context.rows = [...old, {date:'2026-09-04'}];
  assert.deepEqual(Array.from(f.run('overviewTrend.trendSelection(rows).points'), row => row.date), ['2026-08-31','2026-09-04']);
  f.run("trendState.range='custom';trendState.start=0;trendState.end=1;");
  assert.deepEqual(Array.from(f.run('overviewTrend.trendSelection(rows).points'), row => row.date), ['2026-07-03','2026-08-03']);
});

test('overview sync refreshes the chart while preserving birth-month draft and focus', t => {
  const f = createAppFixture(t);
  const form = f.element('overviewBirthMonthForm');
  const input = f.element('overviewBirthMonth');
  const mount = f.element('trendChartMount');
  input.value = '1986-02';
  input.focus();
  f.run(`
    page='overview';
    transactions=[{id:'t',date:'2026-09-01',symbol:'0050',quantity:10,price:100,fee:0,acquisitionType:'MANUAL_BUY'}];
    marketCaches=[{symbol:'0050',prices:[{date:'2026-09-01',close:100}],dividends:[]}];
    trendState.frequency='day';
    repaintTrend();
  `);
  const before = mount.innerHTML;
  f.run(`
    marketCaches=[{...marketCaches[0],prices:[...marketCaches[0].prices,{date:'2026-09-04',close:120}]}];
    refreshMarketView();
  `);
  assert.notEqual(mount.innerHTML, before);
  assert.match(mount.innerHTML, /2026\/09\/04/);
  assert.equal(f.nodes.get('#overviewBirthMonthForm'), form);
  assert.equal(input.value, '1986-02');
  assert.equal(f.doc.activeElement, input);
});

test('trend history keeps transactions and payouts within the as-of date and aggregates monthly totals',async()=>{
  const {calculateTrendHistory,aggregateTrendMonths}=await import('../frontend/js/domain/trend.js');
  const txs=[{date:'2026-01-02',symbol:'0050',quantity:10,price:100,fee:0,acquisitionType:'MANUAL_BUY'},{date:'2026-01-09',symbol:'0050',quantity:2,price:110,fee:0,acquisitionType:'RECURRING_INVESTMENT'}];
  const rows=calculateTrendHistory({transactions:txs,marketCaches:[{symbol:'0050',prices:[{date:'2026-01-02',close:100},{date:'2026-01-09',close:110}],dividends:[{exDate:'2026-01-10',paymentDate:'2026-02-01',cash:1}]}],dateBasis:'PAYMENT_DATE',asOfDate:'2026-01-15'});
  assert.equal(rows.at(-1).date,'2026-01-09');assert.equal(rows.at(-1).market,1320);
  const monthly=aggregateTrendMonths(rows);assert.equal(monthly.length,1);assert.equal(monthly[0].dailyInvest,1220);assert.equal(monthly[0].transactions,2);assert.equal(monthly[0].dividends,0);
});

test('daily positions handle stale quotes across splits and preserve trade and market event order', async () => {
  const { calculateTrendHistory } = await import('../frontend/js/domain/trend.js');
  const day = n => '2026-01-0' + n;
  const buy = (symbol, n, quantity, price) => ({
    symbol, date:day(n), quantity, price, fee:0, acquisitionType:'MANUAL_BUY',
  });
  const input = {
    transactions:[
      buy('0050', 2, 4, 25), buy('2330', 1, 3, 50), buy('0050', 1, 10, 100),
      buy('00999', 1, 1, 60), buy('2330', 2, 2, 110),
    ],
    marketCaches:[
      { symbol:'2330', prices:[{ date:day(2), close:110 }], splits:[{ date:day(2), ratio:0.5 }] },
      {
        symbol:'0050', prices:[
          { date:day(4), close:53 }, { date:day(1), close:100 }, { date:day(2), close:0 },
          { date:day(4), close:55 }, { date:day(5), close:90 },
        ],
        splits:[{ date:day(3), ratio:0.5 }, { date:day(2), ratio:4 }],
        dividends:[{ exDate:day(2), paymentDate:day(4), cash:1 }],
      },
      { symbol:'00999', prices:[{ date:day(4), close:62 }] },
      { symbol:'00878', splits:[{ date:day(2), ratio:3 }] },
    ],
    dateBasis:'PAYMENT_DATE', asOfDate:day(4),
  };
  const original = structuredClone(input);
  const rows = calculateTrendHistory(input);
  assert.deepEqual(input, original);
  assert.deepEqual(rows.map(row => row.date), [day(1), day(2), day(3), day(4)]);
  assert.deepEqual(rows.map(row => row.cost), [1210, 1530, 1530, 1530]);
  assert.deepEqual(rows.map(row => row.market), [1210, 1545, 1545, 1657]);
  assert.deepEqual(rows.map(row => row.missing), [['2330', '00999'], ['00999'], ['00999'], []]);
  assert.deepEqual(rows[1].events.map(row => [row.symbol, row.isNew]), [['0050', false], ['2330', false]]);
  assert.deepEqual(rows[1].splits.map(row => row.symbol), ['2330', '0050']);
  assert.equal(rows[3].dividends, 40);
});

test('repeated chart lookups reuse history and invalidate after transactions, prices or settings change',t=>{
  const f=createAppFixture(t);
  f.run(`transactions=[{id:'t',date:'2026-01-02',symbol:'0050',quantity:10,price:100,fee:0,acquisitionType:'MANUAL_BUY'}];marketCaches=[{symbol:'0050',prices:[{date:'2026-01-02',close:100}],dividends:[]}];let calculations=0;const originalTrendHistory=calculateTrendHistory;calculateTrendHistory=inputs=>{calculations++;return originalTrendHistory(inputs);};`);
  for(let i=0;i<50;i++)f.run('overviewTrend.trendDailySeries();overviewTrend.trendSeries();overviewTrend.trendSelection();');
  assert.equal(f.run('calculations'),1);
  f.run("marketCaches=[{...marketCaches[0],prices:[{date:'2026-01-02',close:120}]}];overviewTrend.trendDailySeries();");
  assert.equal(f.run('calculations'),2);assert.equal(f.run('overviewTrend.trendDailySeries().at(-1).market'),1200);
  f.run("settingsStore.replace({...settings,dividendDateBasis:'EX_DIVIDEND_DATE'});overviewTrend.trendDailySeries();");assert.equal(f.run('calculations'),3);
  f.run('transactions=[...transactions,{...transactions[0],id:"t2",quantity:1}];overviewTrend.trendDailySeries();');assert.equal(f.run('calculations'),4);
});
