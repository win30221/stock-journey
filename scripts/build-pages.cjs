const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { buildBundle } = require('./build-static.cjs');

const projectRoot = path.resolve(__dirname, '..');
const frontendRoot = path.join(projectRoot, 'frontend');

const publicRoot = path.join(frontendRoot, 'public');
const site = 'https://stock-journey.pages.dev/';

function cloudHomepage() {
  const token = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  if (token && !/^[a-zA-Z0-9_-]+$/.test(token)) {
    throw Error('GOOGLE_SITE_VERIFICATION 請只填 HTML 標記中的 content 驗證碼');
  }
  const verification = token ? `<meta name="google-site-verification" content="${token}" />` : '';
  return fs.readFileSync(path.join(publicRoot, 'index.html'), 'utf8')
    .replaceAll('{{site}}', site)
    .replace('<!-- search-console -->', verification);
}

// Only the homepage is public. Dashboard hashes and account APIs are not sitemap URLs.
function publicAssets() {
  const assets = new Map();
  for (const file of ['404.html', 'google5424173f950aaadf.html', 'home.css', 'journey.svg', 'mark.svg', 'share.png']) {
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
  let html = cloud ? cloudHomepage() : fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf8')
    .replace('<head>', '<head>\n    <meta name="robots" content="noindex" />');
  assets.set('styles.css', styles);
  assets.set('app.bundle.js', bundle);
  for (const [name, content] of assets) {
    if (!html.includes(`"./${name}"`)) continue;
    const version = createHash('sha256').update(content).digest('hex').slice(0, 16);
    html = html.replaceAll(`"./${name}"`, `"./${name}?v=${version}"`);
  }
  assets.set('index.html', html);
  assets.set('my-stock-transactions.csv', fs.readFileSync(path.join(frontendRoot, 'my-stock-transactions.csv')));

  fs.rmSync(outputDirectory, { recursive: true, force: true });
  fs.mkdirSync(outputDirectory, { recursive: true });
  for (const [file, content] of assets) {
    fs.writeFileSync(path.join(outputDirectory, file), content);
  }
  console.log(`built ${path.basename(outputDirectory)}/ for ${cloud ? 'Cloudflare' : 'GitHub'} Pages`);
}

if (require.main === module) {
  buildPages({ cloud:!process.argv.includes('--local') });
}
