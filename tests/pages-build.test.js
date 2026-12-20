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

  for (const file of [...sourceFiles, 'index.html', 'styles.css', 'theme.css', 'theme.js', 'my-stock-transactions.csv'].map(file => `frontend/${file}`).concat([
    'scripts/build-static.cjs', 'scripts/build-pages.cjs'])) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(projectRoot, file), target);
  }
  fs.cpSync(path.join(projectRoot, 'frontend/public'), path.join(fixture, 'frontend/public'), { recursive:true });
  fs.writeFileSync(path.join(fixture, 'frontend/public/private.csv'), 'not for publication');
  fs.writeFileSync(path.join(fixture, 'private.csv'), 'personal transactions');
  fs.writeFileSync(path.join(fixture, 'app.bundle.js'), 'stale bundle');
  const output = path.join(fixture, 'dist');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'private.csv'), 'stale personal file');

  execFileSync(process.execPath, [path.join(fixture, 'scripts/build-pages.cjs')], { env:{ ...process.env, GOOGLE_SITE_VERIFICATION:'public-Token_123', NODE_PATH:path.join(projectRoot, 'node_modules') } });

  assert.deepEqual(fs.readdirSync(output).sort(), [
    '404.html', 'app.bundle.js', 'google5424173f950aaadf.html', 'home.css', 'index.html', 'mark.svg',
    'my-stock-transactions.csv', 'retirement-calculator', 'robots.txt', 'share.png', 'sitemap.xml', 'styles.css', 'theme.css', 'theme.js',
  ]);
  assert.equal(fs.readFileSync(path.join(output, 'app.bundle.js'), 'utf8'), buildBundle());
  for (const file of ['styles.css', 'theme.css', 'theme.js', 'my-stock-transactions.csv']) {
    assert.deepEqual(fs.readFileSync(path.join(output, file)), fs.readFileSync(path.join(projectRoot, 'frontend', file)));
  }
  assert.match(fs.readFileSync(path.join(output, 'index.html'), 'utf8'), /name="stock-journey-storage" content="cloud"/);
  const read = file => fs.readFileSync(path.join(output, file), 'utf8');
  const verificationFile = 'google5424173f950aaadf.html';
  assert.equal(read(verificationFile), `google-site-verification: ${verificationFile}`);
  const home = read('index.html');
  const site = 'https://stock-journey.pages.dev/';
  assert.ok(home.includes(`<link rel="canonical" href="${site}"`));
  assert.ok(home.includes(`property="og:image" content="${site}share.png"`));
  assert.match(home, /name="google-site-verification" content="public-Token_123"/);
  assert.doesNotMatch(home, /noindex|{{site}}/);
  const schema = JSON.parse(home.match(/<script type="application\/ld\+json">([^<]+)</)[1]);
  assert.equal(schema.url, site);
  assert.equal(schema['@type'], 'WebSite');
  assert.ok(read('robots.txt').includes(`Sitemap: ${site}sitemap.xml`));
  assert.match(read('robots.txt'), /Disallow: \/api\//);
  assert.deepEqual([...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [site, site+'retirement-calculator/']);
  const calculator = read('retirement-calculator/index.html');
  assert.ok(home.includes('href="./retirement-calculator/"'));
  assert.ok(calculator.includes(`<link rel="canonical" href="${site}retirement-calculator/"`));
  assert.doesNotMatch(calculator, /noindex|{{site}}|app\.bundle|stock-journey-storage/);
  const app = JSON.parse(calculator.match(/<script type="application\/ld\+json">([^<]+)</)[1]);
  assert.equal(app.url, site+'retirement-calculator/');
  assert.deepEqual(fs.readdirSync(path.join(output, 'retirement-calculator')).sort(),
    ['calculator.css', 'calculator.js', 'index.html']);
  for (const file of ['calculator.css', 'calculator.js']) {
    const version = require('node:crypto').createHash('sha256')
      .update(read('retirement-calculator/'+file)).digest('hex').slice(0, 16);
    assert.ok(calculator.includes(`"./${file}?v=${version}"`));
  }
  const { coverageLandscape } = require('../frontend/js/components/coverage-landscape.js');
  const mountain = coverageLandscape(100, { decorative:true });
  for (const html of [home, calculator]) {
    assert.ok(html.includes(mountain), 'public pages render the shared summit at build time');
    assert.doesNotMatch(html, /journey\.svg|生活費覆蓋達標/);
    for (const file of ['theme.css', 'theme.js']) {
      assert.equal(html.split(file+'?v=').length, 2);
    }
  }
  assert.match(read('404.html'), /name="robots" content="noindex"/);
  const localOutput = path.join(fixture, 'dist-local');
  execFileSync(process.execPath, [path.join(fixture, 'scripts/build-pages.cjs'), '--local'], {
    env:{ ...process.env, CF_PAGES_BRANCH:'test-pr', NODE_PATH:path.join(projectRoot, 'node_modules') },
  });
  assert.deepEqual(fs.readdirSync(localOutput).sort(), [
    'app.bundle.js', 'index.html', 'my-stock-transactions.csv', 'styles.css', 'theme.css', 'theme.js',
  ]);
  const local = fs.readFileSync(path.join(localOutput, 'index.html'), 'utf8');
  assert.match(local, /name="robots" content="noindex"/);
  assert.doesNotMatch(local, /google-site-verification|googleSignIn|rel="canonical"/);
  for (const dir of [output, localOutput]) {
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.equal(html.includes('name="stock-journey-storage"'), dir === output);
    for (const file of ['app.bundle.js', 'styles.css', 'theme.css', 'theme.js']) {
      const version = require('node:crypto').createHash('sha256')
        .update(fs.readFileSync(path.join(dir, file))).digest('hex').slice(0, 16);
      assert.ok(html.includes(`"./${file}?v=${version}"`));
    }
  }
  assert.equal(fs.readFileSync(path.join(fixture, 'app.bundle.js'), 'utf8'), 'stale bundle');
});
