const assert = require('node:assert/strict');
const test = require('node:test');

test('the trail uses unrounded coverage and stops at both ends', async () => {
  const { coveragePosition } = await import('../frontend/js/components/coverage-landscape.js');
  const start = coveragePosition(0);
  const summit = coveragePosition(100);
  for (const missing of [null, undefined, NaN, -1]) {
    assert.deepEqual(coveragePosition(missing), start);
  }
  assert.deepEqual(coveragePosition(150), summit);
  for (const [value, stage] of [[0,0], [0.01,1], [24.99,1], [25,2], [49.99,2], [50,3],
    [74.99,3], [75,4], [99.99,4], [100,5]]) {
    assert.equal(coveragePosition(value).stage, stage);
  }
  assert.notDeepEqual(coveragePosition(51), coveragePosition(59));
  let previous = start;
  for (let i = 1; i <= 1000; i++) {
    const next = coveragePosition(i / 10);
    assert.ok(next.y < previous.y, 'the light climbs at '+i/10);
    assert.ok(Math.hypot(next.x - previous.x, next.y - previous.y) < 2, 'continuous walk at '+i/10);
    previous = next;
  }
});

test('the summit flag appears on the last climb and only marks success at the goal', async () => {
  const { coverageLandscape } = await import('../frontend/js/components/coverage-landscape.js');
  assert.match(coverageLandscape(null), /尚無覆蓋率/);
  assert.doesNotMatch(coverageLandscape(0), /尚無覆蓋率/);
  assert.doesNotMatch(coverageLandscape(74.99), /trail-flag/);
  assert.match(coverageLandscape(75), /trail-flag/);
  assert.doesNotMatch(coverageLandscape(99.99), /生活費覆蓋達標/);
  assert.match(coverageLandscape(100), /生活費覆蓋達標/);
});
