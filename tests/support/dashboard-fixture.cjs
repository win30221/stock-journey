const path = require('node:path');
const { buildSync } = require('esbuild');

// Legacy VM integration tests inspect the dashboard without booting it.
// ESM imports are resolved by the same compiler used for the browser.
let source;
function dashboardFixtureSource() {
  if (!source) {
    const frontend = path.resolve(__dirname, '../../frontend');
    const result = buildSync({
      absWorkingDir:frontend, stdin:{contents:"import './js/app/dashboard.js';", resolveDir:frontend},
      bundle:true, format:'esm', treeShaking:false, target:'es2022', charset:'utf8', write:false,
    });
    source = result.outputFiles[0].text;
  }
  return source;
}
module.exports = { dashboardFixtureSource };
