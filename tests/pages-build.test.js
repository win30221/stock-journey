const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { buildBundle, sourceFiles } = require('../scripts/build-static.cjs');

test('Pages build publishes fresh runtime assets and removes stale or personal files', t => {
  const projectRoot = path.resolve(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-journey-pages-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  for (const file of [...sourceFiles, 'index.html', 'styles.css', 'my-stock-transactions.csv'].map(file => `frontend/${file}`).concat([
    'scripts/build-static.cjs', 'scripts/build-pages.cjs'])) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(projectRoot, file), target);
  }
  fs.writeFileSync(path.join(fixture, 'private.csv'), 'personal transactions');
  fs.writeFileSync(path.join(fixture, 'app.bundle.js'), 'stale bundle');
  const output = path.join(fixture, 'dist');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'private.csv'), 'stale personal file');

  execFileSync(process.execPath, [path.join(fixture, 'scripts/build-pages.cjs')], { env:{ ...process.env, NODE_PATH:path.join(projectRoot, 'node_modules') } });

  assert.deepEqual(fs.readdirSync(output).sort(), [
    'app.bundle.js', 'index.html', 'my-stock-transactions.csv', 'styles.css',
  ]);
  assert.equal(fs.readFileSync(path.join(output, 'app.bundle.js'), 'utf8'), buildBundle());
  for (const file of ['styles.css', 'my-stock-transactions.csv']) {
    assert.deepEqual(fs.readFileSync(path.join(output, file)), fs.readFileSync(path.join(projectRoot, 'frontend', file)));
  }
  assert.match(fs.readFileSync(path.join(output, 'index.html'), 'utf8'), /name="stock-journey-storage" content="cloud"/);
  const localOutput = path.join(fixture, 'dist-local');
  execFileSync(process.execPath, [path.join(fixture, 'scripts/build-pages.cjs'), '--local'], {
    env:{ ...process.env, CF_PAGES_BRANCH:'test-pr', NODE_PATH:path.join(projectRoot, 'node_modules') },
  });
  assert.deepEqual(fs.readdirSync(localOutput).sort(), fs.readdirSync(output).sort());
  for (const dir of [output, localOutput]) {
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.equal(html.includes('name="stock-journey-storage"'), dir === output);
    for (const file of ['app.bundle.js', 'styles.css']) {
      const version = require('node:crypto').createHash('sha256')
        .update(fs.readFileSync(path.join(dir, file))).digest('hex').slice(0, 16);
      assert.ok(html.includes(`"./${file}?v=${version}"`));
    }
  }
  assert.equal(fs.readFileSync(path.join(fixture, 'app.bundle.js'), 'utf8'), 'stale bundle');
});
