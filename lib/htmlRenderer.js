const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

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

/**
 * Extracts Styles.html & Scripts.html into content-hashed static files
 * (/assets/app-<hash>.css and /assets/app-<hash>.js, pre-gzipped) so browsers
 * cache ~950 KB of JS+CSS immutably across page reloads instead of downloading
 * a 1 MB monolith on every refresh.
 */
function buildSplitWebBundle(rootDir = path.resolve(__dirname, '..')) {
  const srcRoot = path.join(rootDir, 'src');
  const stylesPath = path.join(srcRoot, 'frontend', 'Styles.html');
  const scriptsPath = path.join(srcRoot, 'frontend', 'Scripts.html');
  const indexPath = path.join(srcRoot, 'frontend', 'Index.html');

  const rawStylesHtml = fs.readFileSync(stylesPath, 'utf8');
  const cssParts = [];
  const stylePlaceholder = '__CIS_EXTRACTED_STYLESHEET_PLACEHOLDER__';
  const stylesShellTemplate = rawStylesHtml.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssBody) => {
    cssParts.push(String(cssBody || '').trim());
    return stylePlaceholder;
  });
  if (!cssParts.length) {
    throw new Error('Failed to extract <style> block from frontend/Styles.html');
  }
  const rawCss = cssParts.join('\n\n') + '\n';

  const rawScriptsHtml = fs.readFileSync(scriptsPath, 'utf8');
  const scriptMatch = rawScriptsHtml.match(/^\s*<script\b[^>]*>([\s\S]*?)<\/script>\s*$/i);
  if (!scriptMatch) {
    throw new Error('Failed to extract clean <script> block from frontend/Scripts.html');
  }
  const rawJs = scriptMatch[1];

  const cssHash = crypto.createHash('sha1').update(rawCss).digest('hex').slice(0, 12);
  const jsHash = crypto.createHash('sha1').update(rawJs).digest('hex').slice(0, 12);
  const cssUrl = `/assets/app-${cssHash}.css`;
  const jsUrl = `/assets/app-${jsHash}.js`;

  // Preserve theme bootstrap script, Tailwind CDN, Chart.js, Google Fonts & tailwind.config
  // verbatim inside <head>; replace ONLY the <style>...</style> block with <link rel="stylesheet">.
  let linkInserted = false;
  const stylesHeadHtml = stylesShellTemplate.replace(new RegExp(stylePlaceholder, 'g'), () => {
    if (linkInserted) return '';
    linkInserted = true;
    return `<link rel="stylesheet" href="${cssUrl}">`;
  });

  const resolveSplit = (filePath, seen = new Set()) => {
    const normPath = path.resolve(filePath);
    if (seen.has(normPath)) throw new Error('Circular HTML include detected: ' + normPath);
    seen.add(normPath);
    const raw = fs.readFileSync(normPath, 'utf8');
    return raw.replace(/<\?!=\s*include\(['"]([^'"]+)['"]\);\s*\?>/g, (_, targetName) => {
      const normInc = targetName.replace(/\\/g, '/').replace(/\.html$/i, '');
      if (normInc === 'frontend/Styles') {
        return stylesHeadHtml;
      }
      if (normInc === 'frontend/Scripts') {
        return `<script>window.__CIS_RPC_ENDPOINT='/api/rpc';</script>\n  <script src="${jsUrl}"></script>`;
      }
      const targetPath = path.resolve(srcRoot, normInc + '.html');
      if (!fs.existsSync(targetPath)) {
        throw new Error('Included template not found: ' + normInc + '.html');
      }
      return resolveSplit(targetPath, new Set(seen));
    });
  };

  let html = resolveSplit(indexPath);
  html = html.replace(
    /<link id="appFavicon" rel="icon" type="image\/png" href="[^"]*">/,
    '<link id="appFavicon" rel="icon" type="image/png" href="/assets/wizehub-logo-orange.png">'
  );

  const htmlBuf = Buffer.from(html, 'utf8');
  const cssBuf = Buffer.from(rawCss, 'utf8');
  const jsBuf = Buffer.from(rawJs, 'utf8');

  return {
    html,
    htmlBuf,
    htmlGzip: zlib.gzipSync(htmlBuf, { level: 6 }),
    cssUrl,
    cssHash,
    cssBuf,
    cssGzip: zlib.gzipSync(cssBuf, { level: 6 }),
    jsUrl,
    jsHash,
    jsBuf,
    jsGzip: zlib.gzipSync(jsBuf, { level: 6 })
  };
}

module.exports = { buildStandaloneHtml, buildSplitWebBundle, resolveIncludes };
