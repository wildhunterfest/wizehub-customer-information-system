const fs = require('fs');
const path = require('path');

/**
 * Resolves GAS <?!= include('...'); ?> directives recursively from src/
 * and prepares standalone HTML with public /assets/wizehub-logo-orange.png favicon.
 */
function resolveIncludes(filePath, srcRoot, seen = new Set()) {
  const normPath = path.resolve(filePath);
  if (seen.has(normPath)) {
    throw new Error('Circular HTML include detected: ' + normPath);
  }
  seen.add(normPath);

  const raw = fs.readFileSync(normPath, 'utf8');
  const out = raw.replace(/<\?!=\s*include\(['"]([^'"]+)['"]\);\s*\?>/g, (_, targetName) => {
    const cleanTarget = targetName.replace(/\.html$/i, '') + '.html';
    const targetPath = path.resolve(srcRoot, cleanTarget);
    if (!fs.existsSync(targetPath)) {
      throw new Error('Included template not found: ' + cleanTarget);
    }
    return resolveIncludes(targetPath, srcRoot, new Set(seen));
  });
  return out;
}

function buildStandaloneHtml(rootDir = path.resolve(__dirname, '..')) {
  const srcRoot = path.join(rootDir, 'src');
  const indexPath = path.join(srcRoot, 'frontend', 'Index.html');
  let html = resolveIncludes(indexPath, srcRoot);
  // Also allow browser tab to resolve /assets/wizehub-logo-orange.png cleanly on HTTP server
  html = html.replace(
    /<link id="appFavicon" rel="icon" type="image\/png" href="[^"]*">/,
    '<link id="appFavicon" rel="icon" type="image/png" href="/assets/wizehub-logo-orange.png">'
  );
  return html;
}

module.exports = { buildStandaloneHtml, resolveIncludes };
