const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '../..');
const types = {
  'retirement-calculator/index.html':'text/html',
  'retirement-calculator/calculator.js':'application/javascript',
  'retirement-calculator/calculator.css':'text/css',
  'home.css':'text/css', 'mark.svg':'image/svg+xml',
  'index.html':'text/html', 'app.bundle.js':'application/javascript',
  'theme.css':'text/css', 'theme.js':'application/javascript',
  'styles.css':'text/css', 'my-stock-transactions.csv':'text/csv',
};
let browser, server, origin;

before(async () => {
  browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined, args:['--disable-dev-shm-usage'] });
  server = http.createServer(async (request, response) => {
    const [, mode, ...parts] = new URL(request.url, 'http://localhost').pathname.split('/');
    const name = parts.join('/');
    const file = name.endsWith('/') || !name ? name+'index.html' : name;
    if (!['dist', 'dist-local'].includes(mode) || !Object.hasOwn(types, file)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const asset = await fs.readFile(path.join(root, mode, file));
      response.writeHead(200, { 'Content-Type':types[file]+'; charset=utf-8' }).end(asset);
    } catch { response.writeHead(500).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function newPage(t, {hasTouch = false} = {}) {
  const context = await browser.newContext({ viewport:{ width:1360, height:900 }, hasTouch });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('https://api.finmindtrade.com/**', route => {
    const dataset = new URL(route.request().url()).searchParams.get('dataset');
    const catalog = ['0050', '0056', '0057'].map(stock_id => ({ stock_id, stock_name:'測試基金'+stock_id, type:'twse' }));
    return route.fulfill({ json:{ status:200, data:dataset === 'TaiwanStockInfo' ? catalog : [] } });
  });
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  return page;
}
async function assertThinFrame(locator) {
  const frame = await locator.evaluate(el => {
    const css = getComputedStyle(el);
    return [css.borderWidth, css.borderStyle, css.borderColor, getComputedStyle(el.closest('main').querySelector('.panel')).borderTopColor];
  });
  const [width, style, color, panelColor] = frame;
  assert.deepEqual([width, style, color], ['1px', 'solid', panelColor]);
}

function navigate(page, route) { return page.locator(`aside button[data-page="${route}"]`).click(); }
async function exportBackup(page) {
  await page.locator('#tab-data').click();
  const pending = page.waitForEvent('download');
  await page.locator('#backup').click();
  const download = await pending;
  return JSON.parse(await fs.readFile(await download.path(), 'utf8'));
}

async function selectTheme(page, mode) {
  await page.locator('.theme-trigger').click();
  await page.locator(`[role="menuitemradio"][value="${mode}"]`).click();
  assert.equal(await page.locator('.theme-trigger').getAttribute('aria-expanded'), 'false');
}

test('theme menu supports keyboard selection, focus return, outside clicks and a narrow screen', async t => {
  const page = await newPage(t);
  await page.setViewportSize({width:320, height:680});
  await page.goto(origin+'/dist/retirement-calculator/');
  const trigger = page.getByRole('button', {name:/外觀主題/});
  const menu = page.getByRole('menu', {name:'外觀主題'});
  await trigger.press('Enter');
  const bounds = await menu.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  assert.equal(await menu.getByRole('menuitemradio', {checked:true}).innerText(), '跟隨系統');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.locator(':focus').innerText(), '深色');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('html').getAttribute('data-theme-mode'), 'dark');
  assert.ok(await trigger.evaluate(node => document.activeElement === node));
  await trigger.click();
  assert.ok(await menu.locator('[aria-checked="true"] .theme-check').isVisible());
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.ok(await trigger.evaluate(node => document.activeElement === node));
  assert.equal(await menu.isVisible(), false);
  await trigger.click();
  // The menu overlaps the middle of the heading on a narrow phone.
  await page.locator('h1').click({position:{x:5,y:10}});
  assert.equal(await menu.isVisible(), false);
  await trigger.press('ArrowDown');
  await page.keyboard.press('Tab');
  assert.equal(await menu.isVisible(), false);
  assert.ok(await page.locator('.account').evaluate(node => document.activeElement === node));
  assert.equal(await page.locator('html').getAttribute('data-theme-mode'), 'dark');
});

test('theme follows system changes, persists manual choices and syncs open tabs without resetting input', async t => {
  const page = await newPage(t);
  const url = origin+'/dist/retirement-calculator/';
  await page.emulateMedia({ colorScheme:'dark' });
  await page.goto(url);
  const scheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  const picker = page.locator('sj-theme [aria-checked="true"]');
  assert.equal(await picker.getAttribute('value'), 'system');
  assert.equal(await scheme(), 'dark');
  const amount = page.locator('#contribution');
  await amount.fill('31000');
  await page.emulateMedia({ colorScheme:'light' });
  await page.waitForSelector('html[data-theme="light"]');
  const peer = await page.context().newPage();
  await peer.emulateMedia({ colorScheme:'light' });
  await peer.goto(origin+'/dist-local/#settings');
  await peer.locator('.appearance label').filter({hasText:'深色'}).click();
  await page.waitForSelector('html[data-theme-mode="dark"]');
  assert.equal(await picker.getAttribute('value'), 'dark');
  assert.equal(await scheme(), 'dark');
  assert.equal(await amount.inputValue(), '31000');
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['stock-journey:theme']);
  await page.reload();
  assert.equal(await scheme(), 'dark');
  assert.equal(await picker.getAttribute('value'), 'dark');
  await selectTheme(page, 'light');
  await page.emulateMedia({ colorScheme:'dark' });
  assert.equal(await scheme(), 'light');
  await selectTheme(page, 'system');
  assert.equal(await scheme(), 'dark');
  await peer.waitForSelector('html[data-theme-mode="system"]');
  assert.equal(await peer.locator('.appearance :checked').inputValue(), 'system');
  assert.equal(await page.evaluate(() => localStorage.length), 0);
});

test('theme still works without local storage', async t => {
  const page = await newPage(t);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await page.emulateMedia({ colorScheme:'light' });
  await page.goto(origin+'/dist/retirement-calculator/');
  await selectTheme(page, 'dark');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.locator('#apply').click();
  assert.equal(await page.locator('#answer strong').innerText(), '59');
});

test('dashboard keeps a budget draft when switching appearance on desktop and in mobile navigation', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#overview');
  await page.getByRole('button', {name:'前往新增生活費 →'}).click();
  await page.locator('#budgetName').fill('房屋保險');
  await selectTheme(page, 'dark');
  assert.equal(await page.locator('#budgetName').inputValue(), '房屋保險');
  await page.setViewportSize({width:320, height:680});
  assert.equal(await page.locator('.header-actions sj-theme').isVisible(), false);
  await page.getByRole('button', {name:'開啟菜單'}).click();
  const menu = page.locator('.mobile-nav-panel sj-theme');
  assert.equal(await menu.getByRole('button', {pressed:true}).innerText(), '深色');
  await menu.getByRole('button', {name:'淺色'}).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.equal(await page.locator('#budgetName').inputValue(), '房屋保險');
});

test('eight routes share the page shell and keep mobile navigation and content within the viewport', async t => {
  const page = await newPage(t);
  const routes = {
    overview:'投資總覽', budget:'退休生活預算', transactions:'持股與交易',
    'retirement-calculator':'退休試算', dividends:'股息現金流', 'market-data':'市場資料',
    'stock-comparison':'股票比較', settings:'設定',
  };
  await page.goto(origin+'/dist-local/#overview');
  for (const width of [1360, 390, 320]) {
    await page.setViewportSize({width, height:844});
    for (const [route, title] of Object.entries(routes)) {
      await page.evaluate(route => { location.hash = route; }, route);
      const heading = page.getByRole('heading', { name:title, level:1, exact:true });
      await heading.waitFor();
      assert.equal(await page.locator('main > header h1').count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route+' at '+width);
      const eyebrow = page.locator('main > header .eyebrow');
      if (await eyebrow.count()) assert.equal(await eyebrow.isVisible(), false);
    }
  }
  const community = page.getByRole('link',{ name:/FB 粉絲頁/ });
  assert.equal(await community.count(), 0);
  await page.getByRole('button',{ name:'開啟菜單' }).click();
  assert.ok(await community.isVisible());
  await page.locator('.mobile-nav-close').press('Escape');
  await community.waitFor({state:'hidden'});
  assert.equal(await community.count(), 0);
});

test('signed-in header buttons stay aligned when the save message changes', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = {
    settings:[createDefaultSettings()], transactions:[], budgetItems:[],
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}],
  };
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'test',name:'A'}}}));
  await page.route('**/api/data', route => route.fulfill({json:{revision:1,data}}));
  await page.goto(origin+'/dist/#overview');
  await page.locator('#accountToggle').waitFor();
  for (const [width,colorScheme] of [[1360,'dark'],[801,'light'],[800,'dark'],[320,'light']]) {
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({colorScheme});
    await page.waitForSelector(`html[data-theme="${colorScheme}"]`);
    for (const route of ['overview','budget','retirement-calculator']) {
      await page.evaluate(hash => { location.hash = hash; }, route);
      await page.waitForSelector(`aside [aria-current="page"][data-page="${route}"]`, {state:'attached'});
      const layouts = await page.locator('header.has-account').evaluate(header => {
        const status = header.querySelector('#accountSaveStatus');
        const original = status.textContent;
        const buttons = [...header.querySelectorAll('#startBudget,.theme-trigger,#accountToggle')];
        const samples = ['', '已儲存', '儲存中…', '試算條件尚未儲存', '儲存失敗'].map(text => {
          status.textContent = text;
          const boxes = buttons.filter(el => el.offsetWidth).map(el => {
            const {top, left, height, right} = el.getBoundingClientRect();
            return {top,left,height,right};
          });
          const {top,right} = status.getBoundingClientRect();
          return {boxes,top,right,height:header.offsetHeight};
        });
        status.textContent = original;
        return samples;
      });
      const {boxes,top,right} = layouts[0];
      const account = boxes.at(-1);
      assert.equal(boxes.length, 1 + Number(width > 800) + Number(route === 'budget'));
      assert.ok(boxes.every(box => box.height === 44 && box.top === account.top), route+' at '+width);
      assert.ok(top >= account.top + account.height && right === account.right);
      for (const layout of layouts.slice(1)) assert.deepEqual(layout, layouts[0], route+' at '+width);
    }
  }
});

test('retirement chart keeps its selected year and readable details across themes, widths and recalculations', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(), retirementBirthMonth:'1992-02', retirementBirthMonthConfirmed:true,
      retirementMonthlyContribution:30000, retirementWithdrawalRate:4}],
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}],
    budgetItems:[{id:'rent',planId:'default',sortOrder:0,name:'房租',bucket:'NEED',isActive:true,
      calculationMode:'RECURRING',occurrenceAmount:18000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-12'}],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#retirement-calculator');
  const answer = page.locator('.projection-hero');
  const chart = page.locator('#projectionRetirementChart');
  const readout = page.locator('#projectionTooltip');
  const table = page.locator('.chart-data-scroll');
  await chart.waitFor();
  assert.match(await answer.innerText(), /距今 .*年 2 個月/);
  assert.match(await readout.innerText(), /80 歲/);
  assert.match(await readout.innerText(), /本期生活費/);
  await page.locator('[data-projection-index="0"]').click();
  assert.match(await readout.innerText(), /30,000 元/);
  await page.locator('.chart-data-table summary').click();
  assert.equal(await table.locator('tbody tr').count(), 67);
  await chart.press('End');
  await page.getByRole('button',{name:'上一年',exact:true}).click();
  for (const width of [1360,1024,805,390,320]) {
    await page.setViewportSize({width,height:850});
    const colorScheme = width === 390 || width === 1024 ? 'dark' : 'light';
    await page.emulateMedia({colorScheme});
    await page.locator('html[data-theme="'+colorScheme+'"]').waitFor();
    await page.waitForFunction(() => {
      const svg = document.querySelector('.projection-chart-svg');
      return svg.viewBox.baseVal.width === svg.clientWidth;
    });
    await assertThinFrame(answer);
    assert.match(await readout.innerText(), /99 歲/);
    assert.ok(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await chart.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const labels = [...el.querySelectorAll('svg text')].map(label => label.getBoundingClientRect());
      return labels.every(box => box.left >= rect.left && box.right <= rect.right);
    }), 'chart labels fit at '+width);
  }
  await page.locator('[name="otherMonthlyIncome"]').fill('100000');
  assert.match(await answer.innerText(), /現在可退休/);
  assert.ok(await table.isVisible());
  assert.match(await readout.innerText(), /99 歲/);
  await page.locator('.projection-jump').click();
  assert.ok(await answer.evaluate(el => el === document.activeElement));
  await page.locator('[name="otherMonthlyIncome"]').fill('0');
  await page.locator('.projection-assumptions summary').click();
  await page.locator('[name="withdrawalRate"]').fill('0');
  assert.match(await answer.innerText(), /100 歲前尚未達標/);
  await assertThinFrame(answer);
  assert.equal(await chart.locator('.projection-retirement-label').count(), 0);
  await chart.press('Home');
  await page.getByRole('button',{name:'下一年',exact:true}).click();
  assert.match(await readout.innerText(), /35 歲/);
  assert.match(await readout.innerText(), /60,000 元/);
});


test('the retirement projection shortcut opens and focuses budget inflation settings', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#retirement-calculator');
  await page.locator('.projection-assumptions > summary').click();
  await page.locator('#adjustBudgetInflation').click();
  const inflation = page.locator('#budgetInflationRate');
  await inflation.waitFor();
  assert.equal(new URL(page.url()).hash, '#budget');
  assert.equal(await page.locator('#budgetGoalSettings').getAttribute('open'), '');
  assert.ok(await inflation.evaluate(node => document.activeElement === node));
});

test('budget onboarding opens the form directly and renders a useful blank state at desktop and phone widths', async t => {
  const page = await newPage(t);
  for (const width of [1360, 390]) {
    await page.setViewportSize({width, height:844});
    await page.goto(origin+'/dist-local/#overview');
    await page.getByRole('button', {name:'前往新增生活費 →'}).click();
    await page.locator('#budgetName').waitFor();
    assert.equal(new URL(page.url()).hash, '#budget');
    await page.waitForFunction(() => document.activeElement?.id === 'budgetName');
    await assertThinFrame(page.locator('.budget-mode-explanation:visible'));
    assert.equal(await page.locator('.budget-mode-card.selected').evaluate(el => getComputedStyle(el).boxShadow), 'none');
    await page.locator('#cancelBudgetEdit').click();
    assert.ok(await page.getByText('尚未設定', {exact:true}).isVisible());
    assert.equal(await page.locator('#budgetGoalSettings').getAttribute('open'), null);
    assert.ok(await page.locator('#startBudget').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', {name:'餐費', exact:true}).click();
    assert.equal(await page.locator('#budgetName').inputValue(), '餐費');
    assert.equal(await page.locator('#budgetFrequency').inputValue(), 'MONTHLY');
    await page.locator('#cancelBudgetEdit').click();
  }
  await page.locator('#startBudget').click();
  await page.waitForFunction(() => document.activeElement?.id === 'budgetName');
  await page.locator('#budgetName').fill('測試月支出');
  await page.locator('#budgetAmount').fill('12345');
  await page.locator('#budgetItemForm button[type="submit"]').click();
  const total = page.locator('.budget-total strong');
  await total.filter({hasText:'12,345'}).waitFor();
  await page.reload();
  await total.filter({hasText:'12,345'}).waitFor();
  await page.setViewportSize({width:1360, height:900});
  await navigate(page, 'overview');
  await page.getByRole('button', {name:'查看預算明細'}).click();
  assert.equal(new URL(page.url()).hash, '#budget');
  assert.equal(await page.locator('#budgetItemForm').count(), 0);
});

test('budget composition tracks the selected target, buffer and active items on desktop and phone', async t => {
  const page = await newPage(t);
  const {createDefaultSettings} = await import('../../frontend/js/app/settings.js');
  const items = [
    ['房租', 'NEED', 12000], ['餐費', 'NEED', 6000], ['旅遊', 'WANT', 2000],
  ].map(([name, bucket, occurrenceAmount], i) => ({
    id:'expense'+i, planId:'default', name, bucket, sortOrder:i, category:'OTHER', occurrenceAmount,
    isActive:true, frequency:'MONTHLY', intervalCount:1, calculationMode:'RECURRING', adjustForInflation:false,
  }));
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      const storageKey = 'srd-file-fallback:'+key;
      if (!localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify(value));
    }
  }, {
    settings:[createDefaultSettings()], budgetItems:items,
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_AND_WANTS',bufferRateBps:0}],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#budget');
  const total = page.locator('.budget-total strong');
  await total.filter({hasText:'20,000 元'}).waitFor();
  const ring = page.locator('.budget-allocation');
  const parts = () => ring.locator('circle[class]').evaluateAll(nodes => nodes.map(el => el.getAttribute('class')));
  assert.deepEqual(await parts(), ['budget-need','budget-want']);
  assert.equal(await ring.locator('b').innerText(), '90.0%');
  const share = await ring.locator('.budget-need').evaluate(el => parseFloat(el.getAttribute('stroke-dasharray')) / 100);
  assert.ok(Math.abs(share - .9) < .001);
  await page.locator('.budget-composition [data-budget-buffer]').first().click();
  assert.ok(await page.locator('#customBufferRate').evaluate(el => el === document.activeElement));
  await page.locator('[data-buffer-rate="10"]').click();
  await total.filter({hasText:'22,000 元'}).waitFor();
  assert.deepEqual(await parts(), ['budget-need','budget-want','budget-buffer']);
  assert.equal(await page.locator('.budget-group-exclusion').isVisible(), false);
  await page.locator('#budgetTargetMode').selectOption('NEEDS_ONLY');
  await total.filter({hasText:'19,800 元'}).waitFor();
  assert.deepEqual(await parts(), ['budget-need','budget-buffer']);
  assert.match(await page.locator('.budget-breakdown .is-excluded').innerText(), /2,000 元/);
  assert.match(await page.locator('.budget-exclusion').innerText(), /未計入/);
  assert.ok(await page.locator('.budget-group-exclusion').isVisible());
  await page.locator('.budget-difference summary').click();
  assert.match(await page.locator('.budget-difference p').innerText(), /額外安全緩衝 200 元.*26,400 元/);
  await page.locator('.budget-choice').last().click();
  await total.filter({hasText:'22,000 元'}).waitFor();
  assert.equal(await page.locator('#budgetTargetMode').inputValue(), 'NEEDS_AND_WANTS');
  await page.locator('.budget-total [data-budget-target="NEEDS_ONLY"]').click();
  await total.filter({hasText:'19,800 元'}).waitFor();
  assert.ok(await page.locator('.budget-difference p').isVisible());
  const wants = page.locator('[data-budget-group="WANT"]');
  assert.equal(await wants.getAttribute('aria-expanded'), 'false');
  await page.locator('[data-budget-filter="WANT"]').click();
  assert.equal(await wants.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('#budget-list-NEED').isHidden());
  await page.locator('[data-budget-period="year"]').click();
  assert.match(await wants.innerText(), /24,000 元/);
  await page.locator('[data-budget-period="month"]').click();
  assert.match(await wants.innerText(), /2,000 元/);
  await page.locator('.budget-list [data-budget-filter]').click();
  await wants.click();
  assert.ok(await page.locator('#budget-items-WANT').isHidden());
  assert.ok(await page.locator('#budget-items-NEED').isVisible());
  for (const width of [1360,805,390,320]) {
    const colorScheme = width === 805 || width === 390 ? 'dark' : 'light';
    await page.setViewportSize({width,height:900});
    await page.emulateMedia({colorScheme});
    await page.waitForSelector(`html[data-theme="${colorScheme}"]`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok(await page.locator('.budget-summary-grid, .budget-item, .buffer-controls')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
    for (const panel of ['.budget-total','.budget-composition','.budget-comparison']) {
      await assertThinFrame(page.locator(panel));
    }
    const left = await page.locator('.budget-total').boundingBox();
    const right = await page.locator('.budget-composition').boundingBox();
    if (width === 1360) assert.ok(left.x + left.width <= right.x);
    if (width <= 390) assert.ok(left.y + left.height <= right.y);
    assert.ok(await page.locator('.budget-breakdown .budget-buffer strong').isVisible());
  }
  const first = page.locator('.budget-item').first();
  await page.locator('[data-budget-reorder]').click();
  await page.getByRole('button', {name:'將餐費上移'}).click();
  await first.locator('b').filter({hasText:'餐費'}).waitFor();
  await page.locator('[data-budget-reorder]').click();
  const more = first.locator('summary');
  await more.click();
  await page.keyboard.press('Escape');
  assert.equal(await first.locator('details').getAttribute('open'), null);
  await more.click();
  await first.locator('.budget-item-menu [data-budget-toggle]').click();
  await total.filter({hasText:'13,200 元'}).waitFor();
  await page.reload();
  await total.filter({hasText:'13,200 元'}).waitFor();
  assert.match(await first.innerText(), /餐費[\s\S]*已停用/);
  await page.setViewportSize({width:1360,height:900});
  await first.locator('.budget-inline-toggle').click();
  await total.filter({hasText:'19,800 元'}).waitFor();
  await first.locator('.budget-inline-delete').click();
  await page.getByRole('button', {name:'刪除項目',exact:true}).click();
  await total.filter({hasText:'13,200 元'}).waitFor();
  await page.locator('#undoBudgetDelete').click();
  await total.filter({hasText:'19,800 元'}).waitFor();
  await first.locator('[data-budget-edit]').click();
  await page.locator('#budgetAmount').fill('7300');
  await page.locator('[data-budget-period="year"]').click();
  await page.locator('[data-budget-filter="WANT"]').click();
  assert.equal(await page.locator('#budgetAmount').inputValue(), '7300');
  await page.locator('#cancelBudgetEdit').click();
  await total.filter({hasText:'19,800 元'}).waitFor();
});

test('budget preferences preserve draft controls and navigation restores the unsubmitted item', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#budget');
  await page.locator('#startBudget').click();
  const name = page.locator('#budgetName');
  const amount = page.locator('#budgetAmount');
  await name.fill('餐費');
  await amount.fill('18000');
  await amount.evaluate(el => { window.initialAmount = el; });
  await page.locator('#budgetGoalSettings > summary').click();
  assert.equal(await page.locator('#replacementSuggestion').isVisible(), false);
  await page.locator('[data-buffer-rate="10"]').click();
  await page.waitForFunction(() => document.querySelector('[data-buffer-rate="10"]').getAttribute('aria-pressed') === 'true');
  await page.locator('#budgetTargetMode').selectOption('NEEDS_ONLY');
  assert.ok(await amount.evaluate(el => el === window.initialAmount));
  await page.locator('#budgetAdjustForInflation').uncheck();
  await navigate(page, 'settings');
  await navigate(page, 'budget');
  assert.equal(await name.inputValue(), '餐費');
  assert.equal(await amount.inputValue(), '18000');
  assert.equal(await page.locator('#budgetAdjustForInflation').isChecked(), false);
  await name.fill('手機');
  await page.locator('#useReplacementMode').click();
  await navigate(page, 'settings');
  await navigate(page, 'budget');
  assert.equal(await page.locator('#budgetModeReplacement').isChecked(), true);
  await page.locator('#budgetReplacementCycle').fill('0.5');
  await page.locator('#budgetItemForm button[type="submit"]').click();
  await page.locator('[data-budget-edit]').first().waitFor();
  await navigate(page, 'settings');
  const data = await exportBackup(page);
  assert.equal(data.budgetItems.length, 1);
  assert.equal(data.budgetItems[0].replacementCycleYears, 0.5);
  assert.equal(data.budgetItems[0].adjustForInflation, false);
  assert.equal(data.budgetPlans[0].bufferRateBps, 1000);
  assert.equal(data.budgetPlans[0].selectedTarget, 'NEEDS_ONLY');
});

test('market data keeps raw quotes, split-adjusted changes, dividends and usable filters on phones', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  const price = (date, close) => ({date,close,open:close-1,high:close+1,low:close-2,volume:12345678});
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(),marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    transactions:[{id:'buy',symbol:'0050',quantity:1000,price:60,date:'2025-01-02',fee:10,acquisitionType:'MANUAL_BUY'}],
    marketCache:[{
      id:'finmind:0050',symbol:'0050',name:'元大台灣50',
      prices:[price('2025-05-06',210),price('2025-10-09',250),price('2026-12-17',300),price('2026-12-18',75)],
      dividendSchemaVersion:2,splitCheckedThrough:'2026-12-18',splits:[{date:'2026-12-18',ratio:4,type:'分割'}],
      dividendCheckedThrough:'2026-12-18',dividendCoverageFrom:'2024-01-01',
      dividends:[{exDate:'2026-07-01',paymentDate:'2026-08-07',announcementDate:'2026-06-25',cash:1.8,stock:0.56}],
      lastSuccessAt:'2026-12-18T10:03:50Z',
    },{id:'finmind:0056',symbol:'0056',name:'元大高股息',prices:[],dividends:[]}],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#market-data');
  const symbol = page.locator('#marketSymbol');
  const year = page.locator('#marketPriceYear');
  const month = page.locator('#marketPriceMonth');
  const daily = page.locator('#marketPrices tbody');
  const events = page.locator('#marketDividends tbody');
  await symbol.waitFor();
  const sync = page.locator('#marketInfo');
  const priceTab = page.locator('[data-market-target="marketPrices"]');
  const dividendTab = page.locator('[data-market-target="marketDividends"]');
  assert.equal(await sync.getAttribute('aria-expanded'), 'false');
  await sync.click();
  assert.match(await page.locator('.market-sync-facts').innerText(), /18:03:50/);
  assert.match(await page.locator('.market-move').innerText(), /0\.00%/);
  assert.match(await daily.innerText(), /300 元/);
  assert.match(await daily.innerText(), /分割／面額變更/);
  assert.equal(await daily.locator('tr').first().locator('td').nth(5).innerText(), '0.00%');
  assert.equal(await events.isVisible(), false);
  const cursor = page.locator('#marketCursor');
  const output = page.locator('.market-trend output');
  assert.match(await page.locator('.market-trend h2').innerText(), /分割換算/);
  await cursor.press('ArrowLeft');
  assert.match(await output.innerText(), /2026-12-17\s+75 元/);
  await cursor.press('Home');
  assert.match(await output.innerText(), /2025-05-06\s+52.5 元/);
  await cursor.press('End');
  assert.match(await output.innerText(), /2026-12-18\s+75 元/);
  await page.locator('.split-events summary').click();
  assert.match(await page.locator('.split-events').innerText(), /股數 × 4/);
  async function fits() {
    assert.ok(await page.locator('.market-page, .market-page .panel, .market-page .price-table-wrap').evaluateAll(nodes =>
      document.documentElement.scrollWidth <= innerWidth && nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
  }
  for (const width of [1360,1024,805,390,320]) {
    const colorScheme = width === 1024 || width === 390 ? 'dark' : 'light';
    await page.setViewportSize({width,height:830});
    await page.emulateMedia({colorScheme});
    await page.locator('html[data-theme="'+colorScheme+'"]').waitFor();
    await fits();
    const details = daily.locator('.price-expand button').first();
    if (await details.isVisible()) {
      assert.equal(await daily.locator('td[data-label]:visible').count(), 0);
      await details.click();
      assert.equal(await details.getAttribute('aria-expanded'), 'true');
      assert.equal(await daily.locator('td[data-label]:visible').count(), 4);
      assert.match(await daily.innerText(), /12,345,678/);
      await fits();
    } else {
      assert.equal(await daily.locator('td:visible').count(), 14);
    }
    await dividendTab.click();
    assert.equal(await dividendTab.getAttribute('aria-pressed'), 'true');
    assert.equal(await daily.isVisible(), false);
    assert.equal(await events.locator('td:visible').count(), 5);
    assert.match(await events.innerText(), /0\.56/);
    assert.match(await events.innerText(), /2026-06-25/);
    await fits();
    await priceTab.click();
    assert.equal(await priceTab.evaluate(button => document.activeElement === button), true);
  }
  assert.equal(await sync.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.split-events').evaluate(el => el.open), true);
  await year.selectOption('2025');
  assert.equal(await month.inputValue(), '10');
  await month.selectOption('05');
  assert.match(await daily.innerText(), /2025-05-06/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'marketPriceMonth');
  await symbol.selectOption('0056');
  assert.match(await page.locator('.market-browser').innerText(), /無持股・快取保留/);
  assert.equal(await month.count(), 0);
  await symbol.selectOption('0050');
  assert.equal(await year.inputValue(), '2026');
  assert.equal(await month.inputValue(), '12');
});


test('market trend caps valid closes, supports touch and keeps history filters separate', async t => {
  const page = await newPage(t, {hasTouch:true});
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  await page.setViewportSize({width:390,height:830});
  const prices = Array.from({length:43}, (_, i) => ({
    date:new Date(Date.UTC(2026,10,1+i)).toISOString().slice(0,10),
    close:i === 42 ? 0 : 30 + i, volume:i * 1000,
  }));
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(),marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    transactions:[{id:'buy',symbol:'0050',quantity:1000,price:60,date:'2026-11-01',fee:10,acquisitionType:'MANUAL_BUY'}],
    marketCache:[{
      id:'finmind:0050',symbol:'0050',prices,dividendSchemaVersion:2,
      splitCheckedThrough:'2026-12-18',splits:[],syncErrors:['測試報價延遲'],
      dividends:[{exDate:'2026-12-12',paymentDate:'2027-01-07',cash:1.3},{exDate:'2026-07-10',cash:1}],
    },{id:'finmind:0056',symbol:'0056',prices:prices.slice(0,1),dividends:[]}],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#market-data');
  const cursor = page.locator('#marketCursor');
  await cursor.waitFor();
  assert.match(await page.locator('.sync-inline-error').innerText(), /測試報價延遲/);
  assert.match(await page.locator('.market-retry').innerText(), /0050/);
  assert.equal(await cursor.getAttribute('max'), '29');
  assert.match(await cursor.getAttribute('aria-valuetext'), /2026-12-12\s+71 元/);
  await cursor.press('Home');
  assert.match(await cursor.getAttribute('aria-valuetext'), /2026-11-13\s+42 元/);
  await cursor.tap({position:{x:110,y:35}});
  assert.ok(Number(await cursor.inputValue()) > 0);
  const rows = page.locator('#marketPrices tbody tr');
  assert.equal(await rows.count(), 4);
  await page.locator('#marketNext').click();
  assert.match(await rows.first().innerText(), /2026-12-09/);
  await page.locator('#marketShowAll').click();
  assert.equal(await rows.count(), 13);
  await page.locator('#marketPriceMonth').selectOption('11');
  assert.equal(await rows.count(), 30);
  assert.match(await page.locator('.market-quote').innerText(), /71 元/);
  await page.locator('[data-market-target="marketDividends"]').click();
  const year = page.locator('#marketEventYear');
  const history = page.locator('#marketDividends tbody tr');
  assert.equal(await history.count(), 2);
  await year.selectOption('2027');
  assert.equal(await history.count(), 1);
  assert.match(await history.innerText(), /2026-12-12/);
  await year.selectOption('2026');
  assert.match(await history.innerText(), /2026-07-10/);
  await page.locator('[data-market-target="marketPrices"]').click();
  assert.equal(await page.locator('#marketPriceMonth').inputValue(), '11');
  await page.locator('#marketSymbol').selectOption('0056');
  assert.equal(await cursor.count(), 0);
  assert.match(await page.locator('.market-browser').innerText(), /累積兩個交易日/);
});

test('dividend filters preserve paid and announced totals, cross-year receipts and keyboard access', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-09-15T04:00:00Z'));
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(), marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    transactions:[{id:'buy',symbol:'0050',quantity:1000,price:60,date:'2026-01-02',fee:10,acquisitionType:'MANUAL_BUY'}],
    marketCache:[{
      id:'finmind:0050',symbol:'0050',name:'元大台灣50',prices:[{date:'2026-07-31',close:75}],
      dividendSchemaVersion:2,splitCheckedThrough:'2026-09-15',splits:[],
      dividendCheckedThrough:'2026-09-15',dividendCoverageFrom:'2025-01-01',
      dividends:[
        {exDate:'2026-08-03',paymentDate:'2026-09-03',cash:1.8},
        {exDate:'2026-08-20',paymentDate:'2026-09-23',cash:0.7},
        {exDate:'2026-09-02',paymentDate:'2027-01-05',cash:1.2},
      ],
    }],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#dividends');
  const year = page.locator('#dividendYear');
  const amounts = page.locator('.dividend-metrics strong');
  const september = page.locator('[data-dividend-month="2026-09"]');
  await year.waitFor();
  assert.deepEqual(await amounts.allTextContents(), ['2,500 元','1,800 元','700 元','200 元']);
  assert.equal(await page.locator('.dividend-months li').count(), 12);
  const month = page.locator('#dividendMonth');
  const details = page.locator('.dividend-details');
  const events = details.locator('.dividend-event');
  assert.equal(await month.inputValue(), '9');
  assert.match(await september.getAttribute('aria-label'), /部分待發/);
  await september.hover();
  await september.locator('.dividend-tooltip').waitFor();
  await september.press('Escape');
  assert.equal(await month.inputValue(), '0');
  assert.ok(await september.locator('.dividend-tooltip').isHidden());
  await september.press('Enter');
  assert.equal(await month.inputValue(), '9');
  assert.equal(await events.count(), 2);
  assert.equal(await events.first().locator('.receipt-shares').textContent(), '1,000 股');
  assert.match(await events.first().locator('.receipt-cash').textContent(), /1.8 元/);
  assert.match(await events.last().innerText(), /700 元/);
  assert.match(await events.last().innerText(), /待入帳/);
  for (const width of [1440,1024,805,390,320]) {
    const colorScheme = width === 1024 || width === 390 ? 'dark' : 'light';
    await page.setViewportSize({width,height:850});
    await page.emulateMedia({colorScheme});
    await page.locator('html[data-theme="'+colorScheme+'"]').waitFor();
    assert.ok(await details.isVisible());
    assert.ok(await page.locator('.dividend-page, .dividend-months, .dividend-event, .dividend-details').evaluateAll(nodes =>
      document.documentElement.scrollWidth <= innerWidth && nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
    assert.equal(await details.locator('thead').isVisible(), width === 1440);
  }
  await month.selectOption('1');
  assert.equal(await events.count(), 0);
  await page.locator('#dividendAll').click();
  assert.equal(await events.count(), 2);
  await page.locator('#dividendEx').click();
  await page.locator('#dividendEx[aria-pressed="true"]').waitFor();
  assert.deepEqual(await amounts.allTextContents(), ['3,700 元','1,800 元','1,900 元','200 元']);
  await page.locator('#dividendPayment').click();
  await page.locator('#dividendPayment[aria-pressed="true"]').waitFor();
  await year.selectOption('2027');
  assert.deepEqual(await amounts.allTextContents(), ['1,200 元','0 元','1,200 元','100 元']);
  assert.equal(await page.locator('#basisExample b').innerText(), '7 月');
  await page.locator('#dividendEx').click();
  await page.locator('#dividendEx[aria-pressed="true"]').waitFor();
  assert.equal(await page.locator('#basisExample b').innerText(), '6 月');
  await page.setViewportSize({width:1360,height:900});
  await navigate(page, 'settings');
  assert.equal((await exportBackup(page)).settings.dividendDateBasis, 'EX_DIVIDEND_DATE');
  await navigate(page, 'dividends');
  assert.equal(await year.inputValue(), '2026');
  assert.deepEqual(await amounts.allTextContents(), ['3,700 元','1,800 元','1,900 元','200 元']);
  await month.selectOption('9');
  assert.match(await details.innerText(), /2027-01-05/);
});


test('dividend stock and month filters combine without changing the portfolio totals or settings', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-09-15T04:00:00Z'));
  const symbols = ['0050','00878'];
  const dates = Array.from({length:8}, (_, i) => `2026-0${i + 1}-08`);
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(), marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    transactions:symbols.map(symbol => ({
      id:symbol, symbol, quantity:1000, price:20, date:'2026-01-02', fee:0, acquisitionType:'MANUAL_BUY',
    })),
    marketCache:symbols.map(symbol => ({
      id:'finmind:'+symbol, symbol, name:symbol, prices:[{date:'2026-01-07',close:20}],
      dividendSchemaVersion:2, splitCheckedThrough:'2026-09-15', splits:[],
      dividendCheckedThrough:'2026-09-15', dividendCoverageFrom:'2025-01-01',
      dividends:symbol === '0050' ? [{exDate:dates[0],paymentDate:null,cash:2}]
        : dates.map(exDate => ({exDate,paymentDate:exDate,cash:0.5})),
    })),
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#dividends');
  const stock = page.locator('#dividendStock');
  const rows = page.locator('.dividend-event');
  const total = page.locator('.dividend-caption strong');
  const metrics = page.locator('.dividend-metrics strong');
  await stock.waitFor();
  const before = await metrics.allTextContents();
  assert.equal(await total.innerText(), '6,000 元');
  assert.match(await page.locator('.dividend-overview').innerText(), /發放日未確認/);
  await stock.selectOption('00878');
  assert.equal(await total.innerText(), '4,000 元');
  assert.equal(await rows.count(), 6);
  await page.locator('#dividendNext').click();
  assert.equal(await rows.count(), 2);
  assert.equal(await total.innerText(), '4,000 元');
  await page.locator('[data-dividend-month="2026-01"]').click();
  assert.equal(await rows.count(), 1);
  assert.equal(await total.innerText(), '500 元');
  assert.match(await page.locator('.dividend-stock-total').innerText(), /全年 4,000 元/);
  await stock.selectOption('0050');
  assert.equal(await total.innerText(), '2,000 元');
  assert.equal(await rows.locator('.receipt-state').innerText(), '待確認');
  assert.deepEqual(await metrics.allTextContents(), before);
  await page.locator('#dividendEx').click();
  await navigate(page, 'overview');
  await navigate(page, 'dividends');
  await page.locator('#dividendEx[aria-pressed="true"]').waitFor();
});


test('dividend preference is available without receipts, survives reload and retries a failed save', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  let data = {
    settings:[{...createDefaultSettings(),dividendDateBasis:'EX_DIVIDEND_DATE'}],
    transactions:[], budgetItems:[], budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}],
  };
  const attempts = [];
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'test-user',name:'測試帳號'}}}));
  await page.route('**/api/data', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      attempts.push(body);
      if (attempts.length === 1) return route.fulfill({status:503,json:{error:'測試寫入失敗'}});
      data = body.data;
    }
    return route.fulfill({json:{revision:Math.max(1, attempts.length),data}});
  });
  await page.goto(origin+'/dist/#dividends');
  const ex = page.locator('#dividendEx');
  const payment = page.locator('#dividendPayment');
  await page.locator('#divSync').waitFor();
  await ex.click();
  assert.equal(attempts.length, 0);
  await payment.click();
  const retry = page.locator('#operationError button');
  await retry.waitFor();
  assert.equal(await ex.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#basisExample b').innerText(), '6 月');
  await retry.click();
  await page.locator('#dividendPayment[aria-pressed="true"]').waitFor();
  assert.equal(attempts.length, 2);
  assert.equal(data.settings[0].dividendDateBasis,'PAYMENT_DATE');
  await page.reload();
  await page.locator('#dividendPayment[aria-pressed="true"]').waitFor();
  assert.equal(await page.locator('#basisExample b').innerText(), '7 月');
  await navigate(page, 'settings');
  assert.equal(await page.getByText('股息歸屬方式').count(), 0);
  await page.locator('#tab-chart').click();
  await page.locator('label:has(#showNewStockMarker)').click();
  await page.waitForFunction(() => document.querySelector('#settingsSaveStatus')?.textContent === '已自動儲存');
  assert.equal(attempts.length, 3);
  assert.equal(data.settings[0].dividendDateBasis, 'PAYMENT_DATE');
});

test('holdings totals, responsive transaction history and edits stay in sync', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  await page.addInitScript(data => {
    for (const [key, value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    settings:[{...createDefaultSettings(), marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    transactions:[
      {id:42,symbol:'0050',quantity:1000,price:60,date:'2026-01-02',fee:10,acquisitionType:'MANUAL_BUY'},
      {id:'42',symbol:'0056',quantity:500,price:40,date:'2026-03-02',fee:0,acquisitionType:'MANUAL_BUY'},
    ],
    marketCache:['0050','0056'].map((symbol, index) => ({
      id:symbol, symbol, prices:[{date:'2026-12-18',close:index ? 35 : 75}],
      dividendSchemaVersion:2, splitCheckedThrough:'2026-12-20', dividends:[], splits:[],
      dividendCheckedThrough:'2026-12-20', dividendCoverageFrom:'2025-01-01',
    })),
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#transactions');
  const totals = page.locator('.holdings-summary strong');
  const group = page.locator('[data-holding="0050"]');
  await group.waitFor();
  assert.deepEqual(await totals.allTextContents(), ['92,500 元','80,010 元','+12,490 元']);
  assert.equal(await page.locator('[data-holding="0056"] .return-amount').innerText(), '-2,500 元');
  const ring = page.locator('.allocation-ring');
  const legend = page.locator('[data-allocation-symbol="0050"]');
  assert.equal(await ring.locator('[data-slice]').count(), 2);
  assert.match(await legend.innerText(), /81.1%/);
  assert.equal(await group.locator('.group-weight').innerText(), '81.1%');
  assert.equal(await page.locator('[data-holding] tbody tr').count(), 0);
  await legend.press('Enter');
  await page.locator('[data-allocation-symbol="0050"][aria-expanded="true"]').waitFor();
  assert.equal(await ring.locator('b').innerText(), '81.1%');
  assert.ok(await group.locator('summary').evaluate(el => el === document.activeElement));
  const sort = page.locator('[data-sort-holdings]');
  const firstTrade = await group.locator('tbody tr').elementHandle();
  assert.equal(await page.locator('[data-holding="0056"] tbody tr').count(), 0);
  await sort.click();
  assert.ok(await firstTrade.evaluate(row => row.isConnected));
  assert.match(await sort.getAttribute('aria-label'), /由小到大/);
  assert.equal(await page.locator('[data-holding]').first().getAttribute('data-holding'), '0056');
  assert.equal(await group.getAttribute('open'), '');
  await sort.click();
  assert.equal(await page.locator('[data-holding]').first().getAttribute('data-holding'), '0050');
  await group.locator('summary').press('Enter');
  await page.locator('[data-allocation-symbol="0050"][aria-expanded="false"]').waitFor();
  assert.equal(await ring.locator('b').innerText(), '2 檔');
  await group.locator('summary').press('Enter');
  const row = group.locator('tbody tr');
  await row.waitFor();
  assert.equal(await row.locator('.return-value b').innerText(), '+14,990 元');
  for (const width of [1360,1024,805,390,320]) {
    await page.setViewportSize({width,height:850});
    const colorScheme = width === 390 || width === 1024 ? 'dark' : 'light';
    await page.emulateMedia({colorScheme});
    await page.locator('html[data-theme="'+colorScheme+'"]').waitFor();
    assert.ok(await group.evaluate(el => {
      const table = el.querySelector('.group-table-wrap');
      const count = el.querySelector('.group-count').getBoundingClientRect();
      const arrow = el.querySelector('.group-arrow').getBoundingClientRect();
      const right = el.getBoundingClientRect().right;
      return document.documentElement.scrollWidth <= innerWidth && table.scrollWidth <= table.clientWidth + 1
        && arrow.right <= right && arrow.width > 0 && count.right <= right && count.width > 0;
    }), 'holding and history must fit at '+width);
    assert.equal(await group.locator('.group-count').innerText(), '1 筆');
    assert.match(await group.locator('.group-latest').innerText(), /平均 60.01 元/);
    assert.match(await group.locator('.group-quote').innerText(), /2026-12-18/);
    assert.ok(await group.locator('.group-cost').isVisible());
    assert.equal(await row.locator('td:visible').count(), 8);
    const alignment = await row.locator('td[data-label="股數"]').evaluate(el => getComputedStyle(el).textAlign);
    assert.equal(alignment, width === 1360 ? 'right' : 'left');
  }
  await row.locator('[data-trend-transaction]').click();
  await page.locator('#holdingTrendTitle').waitFor();
  await page.locator('[data-close-holding-trend]:focus').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#holdingTrendBackdrop').waitFor({state:'detached'});
  await row.locator('[data-edit-transaction]').click();
  await page.locator('#transactionQuantity').fill('1100');
  await page.locator('#saveTransaction').click();
  await page.locator('#transactionForm').waitFor({state:'detached'});
  assert.ok(await row.isVisible());
  assert.deepEqual(await totals.allTextContents(), ['100,000 元','86,010 元','+13,990 元']);
  assert.match(await legend.innerText(), /82.5%/);
  assert.equal(await group.locator('.group-weight').innerText(), '82.5%');
  await row.locator('.delete').click();
  await page.locator('[data-confirm-accept]').click();
  await group.waitFor({state:'detached'});
  await page.locator('#undoTransactionDelete').click();
  await group.waitFor();
  assert.equal(await group.locator('tbody tr').count(), 0);
  await group.locator('summary').press('Enter');
  await row.waitFor();
  assert.equal(await row.locator('.return-value b').innerText(), '+16,490 元');
  await row.locator('[data-edit-transaction]').click();
  await page.locator('#transactionSymbol').fill('0056');
  await page.locator('#saveTransaction').click();
  const moved = page.locator('[data-holding="0056"][open] tbody tr').filter({hasText:'1,100'});
  await moved.locator('[data-edit-transaction]:focus').waitFor();
  assert.equal(await page.locator('[data-holding="0056"] tbody tr').count(), 2);
});


test('transaction and comparison autocomplete close cleanly and stock dividends disable both steppers', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#transactions');
  await page.locator('[data-add-transaction]').first().click();
  const symbol = page.locator('#transactionSymbol');
  assert.equal(await symbol.inputValue(), '');
  assert.equal(await symbol.getAttribute('aria-controls'), 'transactionStockSuggestions');
  assert.equal(await symbol.getAttribute('role'), 'combobox');
  await symbol.fill('005');
  await page.locator('[data-stock-suggestion]').first().waitFor();
  await symbol.press('ArrowDown');
  await symbol.press('ArrowDown');
  await symbol.press('Enter');
  assert.equal(await symbol.inputValue(), '0056');
  await page.evaluate(() => { location.hash = '#budget'; });
  await page.locator('#startBudget').waitFor();
  await navigate(page, 'transactions');
  assert.equal(await symbol.inputValue(), '0056');
  await page.locator('#transactionType').selectOption('STOCK_DIVIDEND');
  for (const id of ['transactionPrice', 'transactionFee']) {
    assert.ok(await page.locator('#'+id).isDisabled());
    assert.equal(await page.locator('.number-stepper').filter({ has:page.locator('#'+id) }).locator('button:disabled').count(), 2);
  }
  await page.locator('#cancelTransaction').click();
  await navigate(page, 'stock-comparison');
  const query = page.locator('#comparisonQuery');
  await query.fill('005');
  await page.locator('[data-comparison-option]').first().waitFor();
  await query.press('ArrowUp');
  assert.match(await query.getAttribute('aria-activedescendant'), /2$/);
  await query.press('Escape');
  await query.press('Enter');
  assert.equal(await page.locator('[data-remove-comparison]').count(), 0);
  assert.equal(await query.getAttribute('aria-activedescendant'), null);
  await query.press('ArrowDown');
  await query.press('Enter');
  assert.equal(await page.locator('[data-remove-comparison="0050"]').count(), 1);
});

test('opening the local HTML restores and re-exports an older budget and confirmed birth month', async t => {
  const page = await newPage(t);
  const url = pathToFileURL(path.join(root, 'frontend/index.html')).href;
  await page.goto(url+'#settings');
  const backup = { schemaVersion:3, transactions:[], settings:{ id:'default', retirementBirthMonth:'1961-02',
    retirementBirthMonthConfirmed:true, retirementCurrentAge:65, retirementTargetAge:60, retirementInflationRate:2 },
    budgetPlans:[{id:'plan', selectedTarget:'NEEDS_ONLY', bufferRateBps:500}],
    budgetItems:[{id:'living', bucket:'NEED', name:'固定租金', calculationMode:'RECURRING', frequency:'MONTHLY',
      occurrenceAmount:18000, amountBaseMonth:'2026-01', adjustForInflation:false}] };
  await page.locator('#tab-data').click();
  await page.locator('#restore').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await page.locator('[data-confirm-accept]').click();
  await page.waitForFunction(() => Boolean(localStorage.getItem('srd-file-fallback:active')));
  await page.reload();
  const restored = await exportBackup(page);
  assert.equal(restored.settings.retirementBirthMonth, '1961-02');
  assert.equal(restored.settings.retirementInflationRate, 2);
  assert.equal(restored.budgetItems[0].planId, 'plan');
  assert.equal(restored.budgetItems[0].adjustForInflation, false);
});

test('a synchronous IndexedDB error rolls back every cleared collection during restore', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#settings');
  const before = await exportBackup(page);
  assert.equal(before.budgetPlans.length, 1);
  const replacement = {
    ...before, budgetPlans:[{id:'new-plan'}],
    transactions:[{id:'new-trade', date:'2026-04-01', symbol:'0050', acquisitionType:'MANUAL_BUY', quantity:10, price:100, fee:0}],
  };
  // Trigger a native DataError after the earlier stores and plan clear have been queued.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'budgetPlans' && value.id === 'new-plan') {
        IDBObjectStore.prototype.put = put;
        return put.call(this, {id:true});
      }
      return put.call(this, value, ...args);
    };
  });
  await page.locator('#restore').setInputFiles({
    name:'backup.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(replacement)),
  });
  await page.locator('[data-confirm-accept]').click();
  assert.match(await page.locator('#operationError').innerText(), /無法還原備份.*IDBObjectStore/);
  const after = await exportBackup(page);
  assert.deepEqual(after.transactions, before.transactions);
  assert.deepEqual(after.budgetPlans, before.budgetPlans);
  assert.deepEqual(after.settings, before.settings);
});

test('cloud mode keeps a device cache clear and invalid projection input out of the account snapshot', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = { transactions:[],settings:[{ ...createDefaultSettings(), retirementBirthMonth:'1961-02',retirementBirthMonthConfirmed:true }],
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}],
    budgetItems:[{id:'rent',planId:'default',sortOrder:0,name:'房租',bucket:'NEED',isActive:true,calculationMode:'RECURRING',
      occurrenceAmount:12000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-01'}] };
  const writes = [];
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'test-user',name:'測試帳號',email:'test@example.test'}}}));
  await page.route('**/api/data', route => {
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
    return route.fulfill({json:{ revision:writes.length+1, data:writes.at(-1)?.data || data }});
  });
  await page.goto(origin+'/dist/#settings');
  await page.locator('.appearance label').filter({hasText:'深色'}).click();
  assert.equal(await page.locator('.header-actions sj-theme [aria-checked="true"]').getAttribute('value'), 'dark');
  await navigate(page, 'budget');
  await page.setViewportSize({width:820, height:900});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({width:1360, height:900});
  await navigate(page, 'settings');
  await page.locator('#tab-data').click();
  await page.locator('#clearMarket').click();
  await page.locator('[data-confirm-accept]').click();
  await page.getByText(/市場快取已清除/).first().waitFor();
  await navigate(page, 'retirement-calculator');
  const contribution = page.locator('[name="monthlyContribution"]');
  const chart = page.locator('#projectionRetirementChart');
  await chart.focus();
  await chart.press('End');
  assert.match(await page.locator('#projectionTooltip').innerText(), /100 歲/);
  await chart.press('Home');
  assert.equal(await chart.getAttribute('data-active-index'), '0');
  await contribution.fill('1');
  await contribution.fill('');
  assert.equal(await contribution.getAttribute('aria-invalid'), 'true');
  assert.match(await page.locator('#retirementProjectionResult').innerText(), /請修正/);
  assert.match(await page.locator('#accountSaveStatus').innerText(), /尚未儲存/);
  await navigate(page, 'settings');
  assert.doesNotMatch(await page.locator('#accountSaveStatus').innerText(), /儲存中/);
  assert.deepEqual(writes, []);
});

test('a late CSV cannot restore cleared trades and two tabs cannot commit the same file twice', async t => {
  const page = await newPage(t);
  const second = await page.context().newPage();
  const url = origin+'/dist-local/#transactions';
  const file = { name:'trades.csv',mimeType:'text/csv',buffer:Buffer.from(
    'date,acquisition_type,symbol,quantity,price,fee\n2026-04-01,MANUAL_BUY,0050,10,100,0') };
  async function selectFile(tab) {
    const chooser = tab.waitForEvent('filechooser');
    await tab.locator('[data-transaction-import]').first().click();
    await (await chooser).setFiles(file);
  }
  await page.goto(url);
  await page.locator('[data-transaction-import]').first().waitFor();
  await second.goto(url);
  const reader = await page.context().newPage();
  await reader.goto(origin+'/dist-local/#settings');
  await reader.locator('#tab-data').click();
  await reader.locator('#backup').waitFor();
  await Promise.all([selectFile(page), selectFile(second)]);
  await Promise.any([page, second].map(tab => tab.getByText(/這份 CSV 已匯入過/).first().waitFor()));
  assert.equal((await exportBackup(reader)).transactions.length, 1);
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function () {
      return new Promise(resolve => { window.finishReading = () => resolve(read.call(this)); });
    };
  });
  await selectFile(page);
  await page.waitForFunction(() => typeof window.finishReading === 'function');
  await navigate(page, 'settings');
  await page.locator('#tab-data').click();
  await page.locator('#clearAll').click();
  await page.locator('[data-confirm-accept]').click();
  await page.getByText(/資料已清除|全部資料已清除|已清除所有資料/).first().waitFor();
  await page.evaluate(() => window.finishReading());
  assert.equal((await exportBackup(page)).transactions.length, 0);
});

test('a mixed CSV opens the same cancellable confirmation as other data changes', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#transactions');
  const file = { name:'mixed.csv',mimeType:'text/csv',buffer:Buffer.from(
    'date,acquisition_type,symbol,quantity,price,fee\n2026-04-01,MANUAL_BUY,0050,1,100,0\ninvalid,MANUAL_BUY,0050,2,99,0') };
  async function choose() {
    const pending = page.waitForEvent('filechooser');
    await page.locator('[data-transaction-import]').first().click();
    await (await pending).setFiles(file);
    return page.getByRole('alertdialog');
  }
  let dialog = await choose();
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /第 3 列/);
  await dialog.getByRole('button', {name:'取消匯入'}).click();
  await navigate(page, 'settings');
  assert.equal((await exportBackup(page)).transactions.length, 0);
  await navigate(page, 'transactions');
  dialog = await choose();
  await dialog.getByRole('button', {name:'匯入有效交易'}).click();
  await page.getByText(/已匯入 1 筆交易/).first().waitFor();
  await navigate(page, 'settings');
  const saved = (await exportBackup(page)).transactions;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].sourceRowNumber, 2);
  assert.ok(saved[0].importFileFingerprint);
});

test('budget storage failures preserve the input and a revision conflict opens the latest snapshot separately', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = { settings:[createDefaultSettings()], transactions:[], budgetItems:[],
    budgetPlans:[{id:'default', selectedTarget:'NEEDS_ONLY', bufferRateBps:0}] };
  const attempts = [];
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'test-user',name:'測試帳號'}}}));
  await page.route('**/api/data', route => {
    if (route.request().method() !== 'PUT') return route.fulfill({json:{revision:1, data}});
    attempts.push(route.request().postDataJSON());
    return route.fulfill({status:attempts.length === 1 ? 503 : 409, json:{error:'測試寫入失敗'}});
  });
  await page.goto(origin+'/dist/#budget');
  await page.locator('#startBudget').click();
  await page.locator('#budgetName').fill('房租');
  await page.locator('#budgetAmount').fill('12000');
  await page.locator('#budgetItemForm button[type="submit"]').click();
  const alert = page.locator('#operationError');
  await alert.getByRole('button').waitFor();
  await page.locator('#budgetAmount').fill('13000');
  await alert.getByRole('button').click();
  const latest = alert.getByRole('link', { name:/查看最新資料/ });
  await latest.waitFor();
  assert.equal(await latest.getAttribute('href'), page.url());
  assert.equal(await latest.getAttribute('target'), '_blank');
  assert.equal(await alert.getByRole('button').count(), 0);
  assert.equal(await page.locator('#budgetAmount').inputValue(), '13000');
  assert.deepEqual(attempts.map(write => write.data.budgetItems[0].occurrenceAmount), [12000,13000]);
});

test('a failed account backup can be downloaded on retry and clearing requires a fresh confirmation', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = { settings:[createDefaultSettings()], transactions:[], budgetItems:[],
    budgetPlans:[{id:'default', selectedTarget:'NEEDS_ONLY', bufferRateBps:0}] };
  let failRead = false;
  let writes = 0;
  let clearRequests = 0;
  let snapshot = data;
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'backup-test',name:'測試帳號'}}}));
  await page.route('**/api/data', route => {
    const put = route.request().method() === 'PUT';
    const next = put ? route.request().postDataJSON().data : null;
    if (put) {
      writes++;
      if (!next.settings.length && !next.budgetPlans.length) clearRequests++;
    }
    if ((put && writes === 1) || (!put && failRead)) return route.fulfill({status:503,json:{error:'暫時無法連線'}});
    if (put) snapshot = next;
    return route.fulfill({json:{revision:1+writes,data:snapshot}});
  });
  await page.goto(origin+'/dist/#settings');
  await page.locator('#tab-data').click();
  const backup = page.locator('#backup');
  await backup.waitFor();
  failRead = true;
  await backup.click();
  const alert = page.locator('#operationError');
  await alert.getByText(/無法匯出備份/).waitFor();
  failRead = false;
  const download = page.waitForEvent('download');
  await alert.getByRole('button', {name:'重試匯出'}).click();
  const payload = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
  assert.equal(payload.budgetPlans[0].id, 'default');
  assert.equal(await alert.count(), 0);

  await page.locator('#clearAll').click();
  const accept = page.locator('[data-confirm-accept]');
  await accept.click();
  const retry = alert.getByRole('button', {name:'重試清除'});
  await retry.click();
  await page.locator('[data-confirm-cancel]').click();
  assert.equal(writes, 1);
  await retry.click();
  await accept.waitFor();
  assert.equal(writes, 1);
  await accept.click();
  await page.getByText('帳號個人資料已清除', {exact:true}).waitFor();
  assert.equal(clearRequests, 2);
});

test('public SEO content is readable before JavaScript runs', async t => {
  const page = await browser.newPage({ javaScriptEnabled:false });
  t.after(() => page.context().close());
  await page.goto(origin+'/dist/');
  assert.match(await page.title(), /存股退休.*退休金試算/);
  assert.ok(await page.locator('.home-hero .journey-landscape svg').isVisible());
  assert.match(await page.locator('h1').innerText(), /我幾歲能退休/);
  assert.match(await page.locator('#features').innerText(), /股息現金流/);
  assert.match(await page.locator('meta[name="description"]').getAttribute('content'), /生活費/);
  assert.equal(await page.locator('.shell').count(), 0);
});

test('signed-in reloads never paint the homepage, even before the bundle runs', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = {
    settings:[createDefaultSettings()], transactions:[], budgetItems:[],
    budgetPlans:[{ id:'default', selectedTarget:'NEEDS_ONLY', bufferRateBps:0 }],
  };
  let reads = 0;
  const sessions = [];
  let holdSession, holdBundle;
  await page.addInitScript(() => {
    window.homeFrames = 0;
    function checkFrame() {
      if (document.querySelector('.home')?.getClientRects().length) window.homeFrames++;
      if (!document.querySelector('.shell')) requestAnimationFrame(checkFrame);
    }
    requestAnimationFrame(checkFrame);
  });
  await page.route('**/app.bundle.js*', async route => {
    await holdBundle;
    await route.continue();
  });
  await page.route('**/api/session', async route => {
    sessions.push(route.request().headers()['x-session-snapshot']);
    await holdSession;
    await route.fulfill({ json:{
      user:{ id:'test', name:'測試帳號' }, snapshot:{ revision:3, data },
    } });
  });
  await page.route('**/api/data', route => {
    reads++;
    return route.fulfill({ json:{ revision:3, data } });
  });
  const url = origin+'/dist/#budget';
  await page.goto(url);
  await page.locator('.budget-page').waitFor();
  assert.equal(await page.evaluate(() => window.homeFrames), 0);
  const bundle = Promise.withResolvers();
  const session = Promise.withResolvers();
  holdBundle = bundle.promise;
  holdSession = session.promise;
  const started = page.waitForRequest('**/api/session');
  await page.reload({ waitUntil:'commit' });
  await started;
  await page.locator('#sessionLoading').waitFor();
  assert.equal(await page.locator('.home').isVisible(), false);
  bundle.resolve();
  await page.waitForLoadState('domcontentloaded');
  assert.equal(await page.locator('.home').isVisible(), false);
  assert.equal(await page.locator('.shell').count(), 0);
  session.resolve();
  await page.locator('.budget-page').waitFor();
  assert.equal(await page.evaluate(() => window.homeFrames), 0);
  assert.equal(await page.locator('h1').innerText(), '退休生活預算');
  assert.equal(page.url(), url);
  assert.deepEqual(sessions, ['1', '1']);
  assert.equal(reads, 0);
});

test('startup failure releases the loading view and offers a retry', async t => {
  const page = await newPage(t);
  await page.route('**/api/session', route => route.abort());
  const bookmark = origin+'/dist/#transactions';
  await page.goto(bookmark);
  await page.locator('#retryLogin').waitFor();
  assert.match(await page.locator('#loginStatus').innerText(), /檢查網路/);
  assert.equal(await page.locator('#sessionLoading').isVisible(), false);
  await page.route('**/app.bundle.js*', route => route.abort());
  await page.locator('#retryLogin').click();
  await page.locator('#loginStatus').filter({ hasText:'無法載入網站程式' }).waitFor();
  assert.equal(await page.locator('#retryLogin').isVisible(), true);
  assert.equal(page.url(), bookmark);
});

test('visitors can read, migrate, sign in to a bookmarked route, and sign out', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = { settings:[createDefaultSettings()], transactions:[], budgetItems:[],
    budgetPlans:[{id:'default', selectedTarget:'NEEDS_ONLY', bufferRateBps:0}] };
  let authenticated = false;
  const reads = [];
  await page.route('**/api/session', route => route.fulfill({status:401, json:{error:'login'}}));
  await page.route('**/api/config', route => route.fulfill({json:{clientId:'test', nonce:'test'}}));
  await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
    contentType:'application/javascript',
    body:`window.google = {accounts:{id:{
      initialize(options) { this.login = options.callback; },
      renderButton(target) {
        const signIn = document.createElement('button');
        signIn.textContent = 'Google';
        signIn.onclick = () => this.login({credential:'test'});
        target.append(signIn);
      }
    }}};`,
  }));
  await page.route('**/api/login', route => {
    authenticated = true;
    return route.fulfill({json:{user:{id:'demo', name:'測試帳號'}}});
  });
  await page.route('**/api/data', route => {
    reads.push(authenticated);
    return route.fulfill({json:{revision:1,data}});
  });
  await page.route('**/api/logout', route => {
    authenticated = false;
    return route.fulfill({json:{}});
  });

  const bookmark = origin+'/dist/#budget';
  await page.goto(bookmark);
  await selectTheme(page, 'dark');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  const login = page.locator('#googleSignIn button');
  await login.waitFor();
  for (const width of [320, 390, 768, 1360]) {
    await page.setViewportSize({width, height:844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.locator('[data-scroll="questions"]').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'questions');
  await page.locator('[data-scroll="migration"]').click();
  const download = page.waitForEvent('download');
  await page.locator('#localBackup').click();
  assert.match((await download).suggestedFilename(), /^stock-local-backup/);
  assert.equal(page.url(), bookmark);
  assert.deepEqual(reads, []);
  await login.click();
  await page.locator('.shell').waitFor();
  assert.equal(await page.locator('h1').innerText(), '退休生活預算');
  assert.equal(await page.locator('.header-actions sj-theme [aria-checked="true"]').getAttribute('value'), 'dark');
  assert.equal(await page.locator('.home').count(), 0);
  assert.equal(page.url(), bookmark);
  assert.deepEqual(reads, [true]);
  await page.locator('.theme-trigger').click();
  await page.locator('#accountToggle').click();
  assert.equal(await page.locator('.theme-trigger').getAttribute('aria-expanded'), 'false');
  await page.locator('#accountLogout').click();
  await login.waitFor();
  assert.equal(await page.locator('.home-bar sj-theme [aria-checked="true"]').getAttribute('value'), 'dark');
  assert.equal(authenticated, false);
  assert.equal(await page.locator('.shell').count(), 0);
  assert.equal(page.url(), bookmark);
});

test('cloud errors leave the public homepage available with a retry', async t => {
  const page = await newPage(t);
  await page.route('**/api/session', route => route.fulfill({status:503,json:{error:'稍後再試'}}));
  await page.goto(origin+'/dist/');
  await page.locator('#retryLogin').waitFor();
  assert.equal(await page.locator('#loginStatus').innerText(), '稍後再試');
  assert.equal(await page.locator('#features').isVisible(), true);
  assert.equal(await page.locator('.shell').count(), 0);
});

test('public calculator is linked and explains the model without JavaScript', async t => {
  const page = await browser.newPage({ javaScriptEnabled:false });
  t.after(() => page.context().close());
  await page.goto(origin+'/dist/');
  await page.locator('.try-calculator').click();
  assert.equal(page.url(), origin+'/dist/retirement-calculator/');
  assert.equal(await page.locator('h1').innerText(), '退休金試算');
  assert.match(await page.locator('article').innerText(), /1,200 萬元/);
  assert.equal(await page.locator('.primary').isDisabled(), true);
});

test('anonymous retirement projections match the shared model without login, storage or outbound data', async t => {
  const page = await newPage(t);
  const requests = [];
  page.on('request', request => requests.push([request.method(), request.url()]));
  const url = origin+'/dist/retirement-calculator/';
  await page.goto(url);
  // Chrome can request the favicon after load. Only allow exact URLs from the original HTML.
  const markup = await fs.readFile(path.join(root, 'dist/retirement-calculator/index.html'), 'utf8');
  const allowed = new Set([url]);
  for (const match of markup.matchAll(/(?:src|href)="(\.\.?\/[^"]+\?v=[a-f0-9]{16})"/g)) {
    allowed.add(new URL(match[1], url).href);
  }
  // The mountain is embedded in the document and needs no separate request.
  assert.deepEqual([...allowed].map(value => new URL(value).pathname).sort(), [
    '/dist/mark.svg', '/dist/retirement-calculator/', '/dist/retirement-calculator/calculator.css',
    '/dist/retirement-calculator/calculator.js', '/dist/theme.css', '/dist/theme.js',
  ]);
  const { calculateRetirementProjection } = await import('../../frontend/js/domain/retirement.js');
  const model = calculateRetirementProjection({
    currentMonth:'2026-01', autoRetirementAge:true, currentAge:35, currentAssets:1000000,
    currentMonthlyExpense:30000, monthlyContribution:20000, annualReturnRate:0.06,
    dividendYield:0.03, withdrawalRate:0, inflationRate:0.02,
  });
  const age = page.locator('#answer strong');
  assert.equal(await age.innerText(), String(model.targetAge));
  assert.equal(await page.locator('#monthly').innerText(), '51,207 元');
  assert.match(await page.locator('#comparison').innerText(), /提早 3 年/);
  await page.locator('#apply').click();
  assert.equal(await page.locator('#contribution').inputValue(), '25000');
  assert.equal(await age.innerText(), '59');
  await page.locator('.reset').click();
  assert.equal(await age.innerText(), '62');
  assert.equal(await page.locator('#contribution').inputValue(), '20000');
  await page.locator('#annual summary').click();
  assert.equal(await page.locator('tbody tr').count(), model.series.length);
  assert.equal(await page.locator('tbody tr').last().locator('th').innerText(), '100 歲');
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({width,height:820});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.locator('#assets').fill('50000000');
  assert.equal(await age.innerText(), '35');
  assert.equal(await page.locator('#compare').isVisible(), false);
  await page.locator('#assets').fill('0');
  await page.locator('#contribution').fill('0');
  assert.equal(await page.locator('#answer').innerText(), '尚未達標');
  assert.equal(await page.locator('#figures').isVisible(), false);
  await page.locator('.primary').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'results');
  assert.equal(page.url(), url);
  assert.deepEqual(requests.filter(([method, target]) => method !== 'GET' || !allowed.has(target)), []);
  assert.deepEqual(await page.evaluate(async () => [localStorage.length, sessionStorage.length,
    (await indexedDB.databases()).length]), [0,0,0]);
});

test('public retirement inputs handle zero rates, income, sale caps and invalid fields', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist/retirement-calculator/');
  await page.locator('#assumptions summary').click();
  const set = (id, value) => page.locator('#'+id).fill(String(value));
  await set('returns', 0);
  await set('inflation', 0);
  await set('yield', 0);
  await set('assets', 50000000);
  const answer = page.locator('#answer');
  assert.equal(await answer.innerText(), '尚未達標');
  await set('withdrawal', 4);
  assert.equal(await answer.locator('strong').innerText(), '35');
  await set('assets', 0);
  await set('income', 30000);
  assert.equal(await answer.locator('strong').innerText(), '35');
  await set('inflation', 11);
  await page.locator('#assumptions summary').click();
  await page.locator('.primary').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'inflation');
  assert.match(await page.locator('#error').innerText(), /通膨/);
  assert.equal(await page.locator('.analysis').isVisible(), false);
  await set('inflation', 2);
  for (const [id, value] of [['age', 17], ['age', 80], ['age', 35.5], ['assets', -1], ['expense', ''], ['expense', 0]]) {
    await set(id, value);
    assert.equal(await page.locator('#'+id).getAttribute('aria-invalid'), 'true');
    assert.equal(await answer.innerText(), '等待輸入');
    await page.locator('.reset').click();
    assert.equal(await answer.locator('strong').innerText(), '62');
  }
});

test('populated overview shares its day/night scene and retirement result across screen sizes', async t => {
  const page = await newPage(t);
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  const prices = Array.from({length:12}, (_,index) => ({
    date:`2026-${String(index + 1).padStart(2,'0')}-05`, close:62 + index * 2,
  }));
  await page.addInitScript(data => {
    for (const [key,value] of Object.entries(data)) {
      localStorage.setItem('srd-file-fallback:'+key, JSON.stringify(value));
    }
  }, {
    transactions:[{id:'buy',symbol:'0050',quantity:60000,price:60,date:'2026-01-02',fee:0,acquisitionType:'MANUAL_BUY'}],
    settings:[{...createDefaultSettings(), retirementBirthMonth:'1986-02', retirementBirthMonthConfirmed:true,
      retirementMonthlyContribution:20000, marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}],
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:0}],
    budgetItems:[{id:'rent',planId:'default',sortOrder:0,name:'房租',bucket:'NEED',isActive:true,calculationMode:'RECURRING',
      occurrenceAmount:30000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-12'}],
    marketCache:[{id:'0050',symbol:'0050',prices,dividendSchemaVersion:2,splitCheckedThrough:'2026-12-20',
      dividendCheckedThrough:'2026-12-20',dividendCoverageFrom:'2025-01-01',
      dividends:[{cash:3,exDate:'2026-05-11',paymentDate:'2026-06-02'},{cash:1,exDate:'2026-12-10',paymentDate:'2026-12-25'}]}],
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#overview');
  const scene = page.locator('.overview-landscape');
  await scene.waitFor();
  assert.equal(await scene.getAttribute('data-stage'), '3');
  await scene.getByRole('img', {name:'退休登山旅程，穿越雲海'}).waitFor();
  assert.equal(await page.locator('.blue-goal-value').innerText(), '50%');
  const markerDistance = await scene.evaluate(el => {
    const path = el.querySelector('.trail-completed');
    const end = path.getPointAtLength(path.getTotalLength());
    const position = el.querySelector('.trail-position').transform.baseVal.consolidate().matrix;
    return Math.hypot(end.x - position.e, end.y - position.f);
  });
  assert.ok(markerDistance < 0.1, 'progress light must sit at the end of the gold trail');
  assert.match(await page.locator('.goal-difference').innerText(), /15,000 元/);
  const metrics = page.locator('.blue-kpis article');
  assert.match(await metrics.nth(0).innerText(), /5,040,000 元/);
  assert.equal(await metrics.nth(1).locator('strong').innerText(), '180,000 元');
  assert.match(await metrics.nth(2).innerText(), /2026 年預計再入帳[\s\S]*60,000 元/);
  const retirement = page.getByRole('region', {name:'退休時間試算'});
  const answer = await retirement.locator('.overview-retirement-answer strong').innerText();
  assert.match(answer, /\d+ 歲可退休/);
  assert.match(await retirement.innerText(), /退休時預估資產/);
  assert.equal(await retirement.locator('details').getAttribute('open'), null);
  for (const width of [1360, 805, 390, 320]) {
    await page.setViewportSize({width,height:860});
    const colorScheme = width <= 390 ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme });
    await page.waitForSelector(`html[data-theme="${colorScheme}"]`);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await scene.locator('.trail-night').isVisible(), width <= 390);
    assert.equal(await scene.locator('.trail-day').isVisible(), width > 390);
    const glow = await scene.locator('.trail-glow').evaluate(el => Number(getComputedStyle(el).opacity));
    assert.ok(colorScheme === 'dark' ? glow > 0 && glow < 1 : glow === 1);
    const estimate = await retirement.boundingBox();
    const coverage = await page.locator('.blue-goal-card').boundingBox();
    const kpis = await page.locator('.blue-kpis').boundingBox();
    const trend = await page.locator('.asset-trend-panel').boundingBox();
    if (width === 1360) {
      assert.equal(estimate.y, coverage.y);
      assert.ok(estimate.x + estimate.width < coverage.x);
    } else {
      assert.ok(estimate.y + estimate.height < coverage.y, 'retirement first at '+width);
    }
    assert.ok(Math.max(estimate.y + estimate.height, coverage.y + coverage.height) < kpis.y);
    assert.ok(kpis.y + kpis.height < trend.y);
    assert.ok(estimate.height < 440, 'compact retirement estimate at '+width);
    const marker = await scene.locator('.trail-position').boundingBox();
    const frame = await scene.boundingBox();
    const label = await page.locator('.blue-goal-value').boundingBox();
    assert.ok(frame.y + frame.height <= label.y);
    assert.ok(marker.height >= 20 && marker.x >= frame.x && marker.x + marker.width <= frame.x + frame.width);
    assert.ok(marker.y >= frame.y && marker.y + marker.height <= frame.y + frame.height);
    assert.ok(await page.locator('.trend-milestone-label').evaluateAll(labels => {
      const boxes = labels.map(el => el.getBoundingClientRect());
      return boxes.length > 1 && boxes.every((a,i) => boxes.slice(i+1).every(b =>
        a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom));
    }), 'milestones overlap at '+width);
  }
  await page.locator('[data-trend-frequency="day"]').click();
  assert.equal(await page.locator('[data-trend-frequency="day"]').getAttribute('aria-pressed'), 'true');
  const assumptions = retirement.locator('.overview-assumptions summary');
  const timeline = retirement.locator('.overview-retirement-timeline');
  assert.ok(await timeline.isHidden());
  await assumptions.click();
  assert.ok(await timeline.isVisible());
  assert.ok(await page.locator('.overview-retirement-assumptions').isVisible());
  assert.match(await retirement.locator('.overview-retirement-assumptions').innerText(), /每月投入 20,000 元.*提領率上限/);
  await retirement.locator('[data-page="retirement-calculator"]').click();
  assert.equal(await page.locator('.projection-hero strong').innerText(), answer.match(/\d+ 歲/)[0]);
  await page.goBack();
  await assumptions.click();
  await retirement.locator('[data-page="budget"]').click();
  await page.locator('.budget-page').waitFor();
  await page.goBack();
  await page.locator('.goal-summary button').click();
  await page.locator('.budget-page').waitFor();
  assert.match(await page.locator('.budget-coverage').innerText(), /50%[\s\S]*平均月股息 15,000 元[\s\S]*每月還差 15,000 元/);
});

test('public pages share the overview mountain without JavaScript in both themes', async t => {
  const page = await browser.newPage({ javaScriptEnabled:false });
  t.after(() => page.context().close());
  const { coverageLandscape } = await import('../../frontend/js/components/coverage-landscape.js');
  await page.setContent(coverageLandscape(100));
  const route = await page.locator('.trail-route').getAttribute('d');
  for (const url of ['/dist/', '/dist/retirement-calculator/']) {
    await page.goto(origin+url);
    const scene = page.locator('.journey-landscape');
    assert.equal(await scene.locator('svg').getAttribute('aria-hidden'), 'true');
    assert.equal(await scene.locator('.trail-route').getAttribute('d'), route);
    assert.equal(await scene.locator('.trail-completed').getAttribute('d'), route);
    for (const width of [1440, 805, 390, 320]) {
      await page.setViewportSize({width, height:900});
      for (const theme of ['light','dark']) {
        await page.locator('html').evaluate((el, mode) => { el.dataset.theme = mode; }, theme);
        assert.equal(await scene.locator('.trail-day').isVisible(), theme === 'light');
        assert.equal(await scene.locator('.trail-night').isVisible(), theme === 'dark');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        const flag = await scene.locator('.trail-flag').boundingBox();
        const frame = await scene.boundingBox();
        assert.ok(flag.y >= frame.y && flag.x + flag.width <= frame.x + frame.width, url+' flag clipped at '+width);
      }
    }
  }
});

test('the ridge narrows toward the summit and the completed trail follows the light', async t => {
  const page = await newPage(t);
  const { coverageLandscape } = await import('../../frontend/js/components/coverage-landscape.js');
  await page.goto('about:blank');
  const lengths = [];
  for (const coverage of [1, 25, 50, 75, 99.99, 100]) {
    await page.setContent(coverageLandscape(coverage));
    const result = await page.evaluate(() => {
      const route = document.querySelector('.trail-route');
      const outline = document.querySelector('#sj-road path');
      const completed = document.querySelector('.trail-completed');
      const light = document.querySelector('.trail-position').transform.baseVal.consolidate().matrix;
      const length = completed.getTotalLength();
      const end = completed.getPointAtLength(length);
      const near = route.getPointAtLength(route.getTotalLength() * .1);
      const far = route.getPointAtLength(route.getTotalLength() * .9);
      return {
        length,
        error: Math.hypot(light.e - end.x, light.f - end.y),
        onTrail: outline.isPointInFill(end),
        wideNear: outline.isPointInFill(new DOMPoint(near.x, near.y + 4)),
        wideFar: outline.isPointInFill(new DOMPoint(far.x, far.y + 4)),
      };
    });
    assert.ok(result.error < .02, 'light at the end of the completed path at '+coverage);
    if (coverage < 100) assert.ok(result.onTrail);
    assert.ok(result.wideNear && !result.wideFar);
    lengths.push(result.length);
  }
  const [, quarter, half, threeQuarters, , total] = lengths;
  assert.ok(Math.abs((half - quarter) - (total - threeQuarters)) < .05);
  assert.ok(Math.abs((threeQuarters - half) - (total - threeQuarters)) < .05);
});

test('the overview route ends at the flag and the light reaches it only at the goal', async t => {
  const page = await newPage(t);
  const { coverageLandscape } = await import('../../frontend/js/components/coverage-landscape.js');
  await page.goto('about:blank');
  for (const coverage of [75, 99, 100, 150]) {
    await page.setContent(coverageLandscape(coverage));
    const flag = page.locator('.trail-flag');
    const color = await flag.locator('path[fill]:not([fill="none"])').evaluate(el => getComputedStyle(el).fill);
    assert.equal(color, 'rgb(255, 179, 67)', 'the flag stays orange after reaching the summit');
    assert.equal(await flag.locator('path[stroke="white"]').count(), coverage >= 100 ? 1 : 0);
    const distances = await page.evaluate(() => {
      const pole = document.querySelector('.trail-flag path');
      const base = pole.getPointAtLength(0).matrixTransform(pole.getCTM());
      return ['.trail-route', '.trail-completed'].map(selector => {
        const path = document.querySelector(selector);
        const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getCTM());
        return Math.hypot(end.x - base.x, end.y - base.y);
      });
    });
    assert.ok(distances[0] < 0.1, 'the whole trail ends at the flag');
    assert.equal(distances[1] < 0.1, coverage >= 100, 'completed path reaches the flag only at the goal');
  }
});

test('comparison edits are reversible and keep chart, dates and missing prices in sync on mobile', async t => {
  const page = await newPage(t);
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  await page.route('https://api.finmindtrade.com/**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('dataset') !== 'TaiwanStockPrice') return route.fallback();
    const stock = params.get('data_id');
    const data = [
      {date:'2026-12-15',close:100}, {date:'2026-12-16',close:103},
      {date:'2026-12-17',close:106}, {date:'2026-12-18',close:stock === '0050' ? 110 : 95},
    ].filter(row => stock !== '0056' || row.date !== '2026-12-16');
    return route.fulfill({ json:{status:200,data} });
  });
  await page.goto(origin+'/dist-local/#stock-comparison');
  const query = page.locator('#comparisonQuery');
  for (const symbol of ['0050','0056','0057']) {
    await query.fill(symbol);
    await page.locator('#comparisonAdd').click();
  }
  const submit = page.locator('#comparisonForm .primary');
  await submit.click();
  const chart = page.locator('#comparisonChart');
  await chart.waitFor();
  const first = page.locator('[data-toggle-series="0050"]');
  assert.equal(await first.locator('strong').innerText(), '+10.00%');
  const gaps = page.locator('[data-toggle-series="0056"]');
  assert.match(await gaps.innerText(), /1 日缺資料/);
  assert.equal((await gaps.locator('path').getAttribute('d')).split('M').length, 3);
  await first.click();
  assert.equal(await chart.locator('circle').count(), 2);
  await chart.press('Home');
  assert.match(await page.locator('#comparisonFocus').innerText(), /2026-12-15/);
  await page.locator('#editComparison').click();
  await page.locator('[data-remove-comparison="0050"]').click();
  await page.setViewportSize({width:320, height:720});
  await page.keyboard.press('Escape');
  assert.equal(await first.getAttribute('aria-pressed'), 'false');
  await page.locator('#editComparison').click();
  await page.locator('[data-remove-comparison="0057"]').click();
  await submit.click();
  await chart.waitFor();
  assert.equal(await page.locator('[data-toggle-series]').count(), 2);
  await page.locator('#editDates').click();
  await page.locator('#comparisonEnd').fill('2026-12-17');
  await submit.click();
  assert.equal(await first.locator('strong').innerText(), '+6.00%');
  await page.locator('[data-comparison-range="30"]').click();
  assert.equal(await first.locator('strong').innerText(), '+10.00%');
  await page.locator('#comparisonStock').click();
  await chart.waitFor();
  await page.locator('#comparisonReinvest').click();
  await chart.waitFor();
  assert.match(await page.locator('.comparison-heading').innerText(), /含息總報酬/);
  await page.locator('.comparison-data summary').click();
  assert.equal(await page.locator('.comparison-data tbody tr').count(), 4);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('settings tabs preserve pending input, theme previews and saved chart controls', async t => {
  const page = await newPage(t);
  await page.goto(origin+'/dist-local/#settings');
  await page.setViewportSize({width:390,height:844});
  for (const colorScheme of ['dark','light']) {
    await page.emulateMedia({colorScheme});
    await page.waitForSelector(`html[data-theme="${colorScheme}"]`);
    assert.equal(await page.locator('.preview-light .trail-day:visible').count(), 2);
    assert.equal(await page.locator('.preview-dark .trail-night:visible').count(), 2);
  }
  await page.locator('#tab-general').press('ArrowRight');
  await page.locator('#trendTooltipEventLimit').fill('8');
  const toggle = page.locator('label:has(#showTotalReturn)');
  await toggle.click();
  assert.equal(await page.locator('.setting-number-field:has(#gainMilestoneInterval) button:disabled').count(), 2);
  await toggle.click();
  await page.locator('.setting-number-field:has(#gainMilestoneInterval) button').last().click();
  assert.equal(await page.locator('#gainMilestoneInterval').inputValue(), '101');
  await page.locator('label:has(#showNewStockMarker)').click();
  await page.locator('#tab-general').click();
  assert.equal(await page.getByText('股息歸屬方式').count(), 0);
  const saved = (await exportBackup(page)).settings;
  assert.equal(saved.trendTooltipEventLimit,8);
  assert.equal(saved.gainMilestoneInterval,1010000);
  assert.equal(saved.showNewStockMarker,false);
  assert.equal(saved.dividendDateBasis,'PAYMENT_DATE');
  await page.reload();
  await page.locator('#editChartPreferences').click();
  assert.equal(await page.locator('#trendTooltipEventLimit').inputValue(), '8');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('retirement scenario stays separate from pending plan saves, restores budget and supports precise controls', async t => {
  const page = await newPage(t);
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  const { createDefaultSettings } = await import('../../frontend/js/app/settings.js');
  const data = {
    transactions:[],
    settings:[{...createDefaultSettings(), retirementBirthMonth:'1992-02', retirementBirthMonthConfirmed:true,
      retirementWithdrawalRate:4, retirementMonthlyContribution:18000}],
    budgetPlans:[{id:'default',selectedTarget:'NEEDS_ONLY',bufferRateBps:1000}],
    budgetItems:[{id:'rent',planId:'default',sortOrder:0,name:'房租',bucket:'NEED',isActive:true,
      calculationMode:'RECURRING',occurrenceAmount:20000,frequency:'MONTHLY',intervalCount:1,amountBaseMonth:'2026-12'}],
  };
  const writes = [];
  await page.route('**/api/session', route => route.fulfill({json:{user:{id:'test',name:'測試帳號'}}}));
  await page.route('**/api/data', route => {
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON().data);
    return route.fulfill({json:{revision:writes.length + 1, data:writes.at(-1) || data}});
  });
  await page.goto(origin+'/dist/#retirement-calculator');
  const input = key => page.locator('[name="'+key+'"]');
  const slider = key => page.locator('[data-slider="'+key+'"]');
  const trial = page.locator('[data-projection-mode="trial"]');
  const plan = page.locator('[data-projection-mode="plan"]');
  const expense = input('monthlyExpense');
  assert.equal(await expense.inputValue(), '22000');
  await input('monthlyContribution').fill('18750');
  await input('annualReturnRate').fill('6.3');
  assert.equal(await slider('monthlyContribution').inputValue(), '18750');
  assert.equal(await slider('annualReturnRate').inputValue(), '6.3');
  const baseline = await page.locator('.projection-kpis').innerText();
  await expense.fill('32680');
  assert.equal(await trial.getAttribute('aria-pressed'), 'true');
  assert.equal(await slider('monthlyExpense').inputValue(), '32680');
  await slider('monthlyContribution').fill('25555');
  assert.equal(await input('monthlyContribution').inputValue(), '25555');
  assert.ok(await page.locator('.projection-original-line').isVisible());
  await input('annualReturnRate').fill('20.1');
  assert.equal(await input('annualReturnRate').getAttribute('aria-invalid'), 'true');
  await slider('annualReturnRate').fill('5.25');
  await input('birthMonth').fill('1986-09');
  await input('otherMonthlyIncome').fill('13580');
  assert.match(await page.locator('#birthMonthHint').innerText(), /40 歲/);
  await page.setViewportSize({width:320,height:820});
  await page.emulateMedia({colorScheme:'dark'});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('[data-restore-budget]').click();
  assert.equal(await expense.inputValue(), '22000');
  await plan.click();
  assert.equal(await input('birthMonth').inputValue(), '1992-02');
  assert.equal(await input('monthlyContribution').inputValue(), '18750');
  assert.equal(await input('annualReturnRate').inputValue(), '6.3');
  assert.equal(await page.locator('.projection-kpis').innerText(), baseline);
  await trial.click();
  assert.equal(await input('otherMonthlyIncome').inputValue(), '13580');
  await page.locator('[data-reset-scenario]').click();
  assert.equal(await plan.getAttribute('aria-pressed'), 'true');
  await slider('monthlyExpense').fill('29001');
  assert.equal(await expense.inputValue(), '29001');
  assert.equal(await trial.getAttribute('aria-pressed'), 'true');
  await page.waitForTimeout(750);
  assert.ok(writes.length);
  for (const write of writes) {
    assert.equal(write.settings[0].retirementBirthMonth, '1992-02');
    assert.equal(write.settings[0].retirementMonthlyContribution, 18750);
    assert.equal(write.settings[0].retirementOtherMonthlyIncome, 0);
    assert.equal(write.budgetItems[0].occurrenceAmount, 20000);
  }
  assert.equal(writes.at(-1).settings[0].retirementAnnualReturnRate, 6.3);
  await page.reload();
  assert.equal(await expense.inputValue(), '22000');
  assert.equal(await plan.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.projection-kpis').innerText(), baseline);
});

test('leaving a holding trend via browser navigation does not block the next market refresh', async t => {
  const page = await newPage(t);
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  await page.addInitScript(() => {
    const save = (key, rows) => localStorage.setItem('srd-file-fallback:' + key, JSON.stringify(rows));
    save('settings', [{id:'default', marketAutoSyncPausedUntil:'2027-01-01T00:00:00Z'}]);
    save('transactions', [{id:'buy',symbol:'0050',date:'2026-12-01',quantity:5,price:55,fee:0,acquisitionType:'MANUAL_BUY'}]);
    save('marketCache', [{id:'finmind:0050',symbol:'0050',name:'測試',prices:[{date:'2026-12-17', close:60}]}]);
  });
  await page.route('https://api.finmindtrade.com/**', route => {
    const dataset = new URL(route.request().url()).searchParams.get('dataset');
    const data = dataset === 'TaiwanStockPrice' ? [{date:'2026-12-18', close:77}]
      : dataset === 'TaiwanStockTradingDate' ? [{date:'2026-12-18'}] : [];
    return route.fulfill({json:{status:200, data}});
  });
  await page.goto(pathToFileURL(path.join(root, 'frontend/index.html')).href+'#transactions');
  await page.locator('[data-holding] summary').click();
  await page.locator('[data-trend-symbol]').click();
  await page.locator('#holdingTrendTitle').waitFor();
  await page.evaluate(() => { location.hash = '#market-data'; });
  await page.locator('#holdingTrendBackdrop').waitFor({state:'detached'});
  assert.equal(await page.locator('.market-quote strong').innerText(), '60 元');
  await page.locator('#marketSync').click();
  await page.locator('.market-quote strong').filter({hasText:'77 元'}).waitFor();
  assert.match(await page.locator('.market-quote').innerText(), /2026-12-18/);
});
