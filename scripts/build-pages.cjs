const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { buildBundle } = require('./build-static.cjs');
const { coverageLandscape } = require('../frontend/js/components/coverage-landscape.js');

const projectRoot = path.resolve(__dirname, '..');
const frontendRoot = path.join(projectRoot, 'frontend');

const publicRoot = path.join(frontendRoot, 'public');
const site = 'https://stock-journey.pages.dev/';

// Keep both public illustrations available before login and without JavaScript.
function publicPage(directory) {
  return fs.readFileSync(path.join(directory, 'index.html'), 'utf8')
    .replaceAll('{{site}}', site)
    .replace('<!-- journey-landscape -->', coverageLandscape(100, { decorative:true }));
}

function cloudHomepage() {
  const token = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  if (token && !/^[a-zA-Z0-9_-]+$/.test(token)) {
    throw Error('GOOGLE_SITE_VERIFICATION 請只填 HTML 標記中的 content 驗證碼');
  }
  const verification = token ? `<meta name="google-site-verification" content="${token}" />` : '';
  return publicPage(publicRoot).replace('<!-- search-console -->', verification);
}

function versionAssets(html, assets, directory = '') {
  return html.replace(/"((?:\.\.?\/)[^"]+)"/g, (original, url) => {
    const name = path.posix.join(directory, url);
    const content = assets.get(name);
    if (content == null) return original;
    const version = createHash('sha256').update(content).digest('hex').slice(0, 16);
    return `"${url}?v=${version}"`;
  });
}

function addCalculator(assets) {
  const directory = 'retirement-calculator';
  const root = path.join(publicRoot, directory);
  const script = buildSync({
    absWorkingDir:root, entryPoints:['calculator.js'], bundle:true, format:'iife',
    target:'es2022', charset:'utf8', legalComments:'none', write:false,
  });
  assets.set(`${directory}/calculator.js`, script.outputFiles[0].text);
  assets.set(`${directory}/calculator.css`, fs.readFileSync(path.join(root, 'calculator.css')));
  assets.set(`${directory}/index.html`, versionAssets(publicPage(root), assets, directory));
}

// Dashboard hashes and account APIs are not sitemap URLs.
function publicAssets() {
  const assets = new Map();
  for (const file of ['404.html', 'google5424173f950aaadf.html', 'home.css', 'mark.svg', 'share.png']) {
    assets.set(file, fs.readFileSync(path.join(publicRoot, file)));
  }
  assets.set('robots.txt', `User-agent: *
Allow: /
Disallow: /api/

Sitemap: ${site}sitemap.xml
`);
  assets.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${site}</loc></url>
  <url><loc>${site}retirement-calculator/</loc></url>
</urlset>
`);
  return assets;
}

// Publish only explicitly listed files, never the whole repository.
function buildPages({ cloud = true } = {}) {
  const outputDirectory = path.join(projectRoot, cloud ? 'dist' : 'dist-local');
  if (cloud && process.env.CF_PAGES_BRANCH && process.env.CF_PAGES_BRANCH !== 'main') {
    throw Error('連線版僅允許從 main 分支部署');
  }
  const bundle = buildBundle();
  const styles = fs.readFileSync(path.join(frontendRoot, 'styles.css'));
  const assets = cloud ? publicAssets() : new Map();
  const html = cloud ? cloudHomepage() : fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf8')
    .replace('<head>', '<head>\n    <meta name="robots" content="noindex" />');
  for (const file of ['theme.css', 'theme.js']) {
    assets.set(file, fs.readFileSync(path.join(frontendRoot, file)));
  }
  if (cloud) addCalculator(assets);
  assets.set('styles.css', styles);
  assets.set('app.bundle.js', bundle);
  assets.set('index.html', versionAssets(html, assets));
  assets.set('my-stock-transactions.csv', fs.readFileSync(path.join(frontendRoot, 'my-stock-transactions.csv')));

  fs.rmSync(outputDirectory, { recursive: true, force: true });
  fs.mkdirSync(outputDirectory, { recursive: true });
  for (const [file, content] of assets) {
    const target = path.join(outputDirectory, file);
    fs.mkdirSync(path.dirname(target), { recursive:true });
    fs.writeFileSync(target, content);
  }
  console.log(`built ${path.basename(outputDirectory)}/ for ${cloud ? 'Cloudflare' : 'GitHub'} Pages`);
}

if (require.main === module) {
  buildPages({ cloud:!process.argv.includes('--local') });
}
