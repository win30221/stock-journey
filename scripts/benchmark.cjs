// Run after npm run build. Optionally pass a second checkout as the baseline.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');

const samples = 7;
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
const root = path.resolve(__dirname, '..');
const catalog = Array.from({length:5000}, (_, i) => ({
  stock_id:String(1000 + (i * 137) % 5000), stock_name:'測試股票' + i,
}));

function measure(action) {
  action();
  const times = [];
  for (let sample = 0; sample < samples; sample++) {
    let count = 0;
    const start = performance.now();
    do {
      action();
      count++;
    } while (performance.now() - start < 25);
    times.push((performance.now() - start) / count);
  }
  return median(times);
}

async function searchTimes(checkout) {
  const { createStockSearch } = await import(pathToFileURL(path.join(checkout, 'frontend/js/app/stock-search.js')));
  const search = createStockSearch({
    getMarketCaches:() => [], isTransactionModalOpen:() => false, getStorage:() => null,
  });
  const build = measure(() => search.setCatalog(catalog));
  // Alternate between exact names and symbols across the entire catalog.
  const queries = Array.from({length:32}, (_, i) => catalog[i * 157]);
  const lookup = measure(() => {
    for (const [i, row] of queries.entries()) {
      assert.equal(search.resolve(i % 2 ? row.stock_id : row.stock_name).symbol, row.stock_id);
    }
  }) / queries.length;
  const suggestions = measure(() => {
    assert.equal(search.suggestions('23')[0].symbol, '2300');
    assert.equal(search.suggestions('測試股票3')[0].name, '測試股票3');
  }) / 2;
  return { build, lookup, suggestions };
}

function portfolio() {
  const calendar = [];
  for (let date = Date.parse('2026-12-18'); calendar.length < 6000; date -= 86400000) {
    const day = new Date(date);
    if (day.getUTCDay() % 6) calendar.push(day.toISOString().slice(0,10));
  }
  calendar.reverse();
  const dates = calendar.slice(-200);
  const marketCache = Array.from({length:10}, (_, i) => ({
    symbol:String(1000+i), id:'finmind:'+(1000+i), name:'測試股票'+i,
    prices:dates.map(date => ({date, close:50+i})), dividends:[], splits:[],
    priceCoverageFrom:dates[0], priceCheckedThrough:dates.at(-1), splitCheckedThrough:dates.at(-1),
    dividendCoverageFrom:'2020-01-01', dividendCheckedThrough:dates.at(-1), dividendSchemaVersion:2,
  }));
  const transactions = marketCache.flatMap(({symbol}) => dates.map(date => ({
    id:symbol+date, date, symbol, quantity:1, price:50, fee:1, acquisitionType:'MANUAL_BUY',
  })));
  return { calendar, marketCache, transactions };
}

async function browserTimes(browser, checkout) {
  const page = await browser.newPage({ viewport:{width:1360, height:900} });
  const { calendar, ...records } = portfolio();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-20T04:00:00Z'));
  await page.addInitScript(data => {
    for (const [store, rows] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:' + store, JSON.stringify(rows));
    }
  }, records);
  await page.route(/^https?:/, route => {
    const dataset = new URL(route.request().url()).searchParams.get('dataset');
    if (dataset !== 'TaiwanStockTradingDate') errors.push('unexpected request: ' + dataset);
    return route.fulfill({json:{status:200, data:calendar.map(date => ({date}))}});
  });
  const response = page.waitForResponse(res => res.url().includes('TaiwanStockTradingDate'));
  const file = pathToFileURL(path.join(checkout,'frontend/index.html'));
  await page.goto(file.href + '#settings');
  await (await response).finished();
  const times = { enter:[], sort:[], expand:[] };
  for (let i = 0; i <= samples; i++) {
    const result = await page.evaluate(async () => {
      const click = selector => {
        const start = performance.now();
        document.querySelector(selector).click();
        void document.body.offsetHeight;
        return performance.now() - start;
      };
      // Let the previous screen settle. Include style and layout for each interaction.
      const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await settle();
      const enter = click('aside [data-page="transactions"]');
      await settle();
      const sort = click('[data-sort-holdings]');
      await settle();
      const group = document.querySelector('[data-holding]');
      const opened = new Promise(resolve => group.addEventListener('toggle', resolve, {once:true}));
      const start = performance.now();
      group.querySelector('summary').click();
      await opened;
      void document.body.offsetHeight;
      const expand = performance.now() - start;
      const rows = group.querySelectorAll('tbody tr');
      if (!rows[0]?.getClientRects().length) throw Error('Expected visible transaction rows');
      return { enter, sort, expand, count:rows.length, symbol:group.dataset.holding,
        totals:[...document.querySelectorAll('.holdings-summary strong')].map(el => el.textContent) };
    });
    assert.equal(result.symbol, '1000');
    assert.equal(result.count, 200);
    assert.deepEqual(result.totals, ['109,000 元','102,000 元','+7,000 元']);
    if (i) for (const key of Object.keys(times)) times[key].push(result[key]);
    await page.evaluate(() => document.querySelector('aside [data-page="settings"]').click());
  }
  await page.close();
  assert.deepEqual(errors, []);
  return Object.fromEntries(Object.entries(times).map(([key, values]) => [key, median(values)]));
}

async function run() {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined});
  try {
    console.log('Median ms per operation, %d samples, Node %s, Chromium %s', samples, process.version, browser.version());
    const checkouts = process.argv[2] ? [path.resolve(process.argv[2]), root] : [root];
    for (const checkout of checkouts) {
      const times = {...await searchTimes(checkout), ...await browserTimes(browser, checkout)};
      console.log(checkout, times);
    }
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
