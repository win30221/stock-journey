const test = require('node:test');
const assert = require('node:assert/strict');

async function allocation(prices) {
  const {calculatePortfolioMetrics} = await import('../frontend/js/domain/portfolio.js');
  const {holdingAllocation} = await import('../frontend/js/components/holding-allocation.js');
  const holdings = prices.map((_,i) => ({symbol:String(i), qty:2, acquisition:10, external:10, reinvested:0}));
  const portfolio = calculatePortfolioMetrics(holdings, id => prices[id] == null ? null : {close:prices[id]}, []);
  return holdingAllocation(portfolio);
}

test('allocation keeps unrounded individual weights when grouping the smaller holdings', async () => {
  const result = await allocation([10,35,20,5,15,10,5]);
  assert.deepEqual(result.parts.map(p => p.symbol), ['1','2','4','0',undefined]);
  assert.equal(result.parts[4].count, 3);
  assert.equal(result.parts[4].weight, 20);
  assert.equal(result.bySymbol.get('5').value, 20);
  assert.equal(result.bySymbol.get('5').weight, 10);
  assert.equal(result.bySymbol.get('6').rank, 4);
  assert.deepEqual((await allocation([5,4,3,2,1])).parts.map(p => p.symbol), ['0','1','2','3','4']);
});

test('allocation uses cost only for partial quotes and never invents weights for unavailable values', async () => {
  const partial = await allocation([15,null]);
  assert.equal(partial.parts[0].weight, 75);
  assert.equal(partial.parts[1].estimated, true);
  assert.equal(partial.parts[1].weight, 25);
  for (const prices of [[null,null],[0,0],[]]) {
    const unavailable = await allocation(prices);
    assert.equal(unavailable.available, false);
    assert.ok(unavailable.parts.every(p => p.weight === null && p.label === '—'));
  }
  assert.equal((await allocation([42])).parts[0].label, '100.0%');
  assert.deepEqual((await allocation([99999,1])).parts.map(p => p.label), ['&gt;99.9%','&lt;0.1%']);
});
