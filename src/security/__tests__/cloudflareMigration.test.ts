import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

function readFile(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
}

function fileExists(relativePath: string): boolean {
  return fs.existsSync(path.join(process.cwd(), relativePath));
}

test('Cloudflare Pages: Node.js fixé >= 22.12.0 LTS (Vite 8) via .node-version et package.json', () => {
  assert.equal(fileExists('.node-version'), true);
  const nodeVersion = readFile('.node-version').trim();
  const match = /^22\.(\d+)\.(\d+)$/.exec(nodeVersion);
  assert.ok(match, `.node-version doit fixer une version Node 22.x exacte (reçu: ${nodeVersion})`);
  assert.ok(Number(match[1]) >= 12, 'La version Node 22.x doit être >= 22.12.0 pour Vite 8');

  const pkg = JSON.parse(readFile('package.json')) as {
    engines?: { node?: string };
    scripts?: Record<string, string>;
  };
  assert.equal(pkg.scripts?.build, 'vite build');
  assert.match(pkg.engines?.node ?? '', />=22\.12\.0/);
});

test('Cloudflare Pages: public/_headers sans règles contradictoires, immutable strict sur ressources fingerprintées, HTML/SW non cachés', () => {
  assert.equal(fileExists('public/_headers'), true);
  const headers = readFile('public/_headers');

  // Sécurité sur /* sans Cache-Control sur /* (évite toute fusion/contradiction sur Cloudflare Pages)
  assert.match(headers, /^\/\*\r?\n(?:[ \t]+.+\r?\n)*?[ \t]+X-Content-Type-Options:\s*nosniff/m);
  assert.match(headers, /[ \t]+X-Frame-Options:\s*SAMEORIGIN/);
  assert.match(headers, /[ \t]+Referrer-Policy:\s*strict-origin-when-cross-origin/);
  assert.equal(headers.includes('! Cache-Control'), false);

  const lines = headers.split(/\r?\n/);
  let currentPath = '';
  const blocks = new Map<string, string[]>();
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      currentPath = trimmed;
      if (!blocks.has(currentPath)) blocks.set(currentPath, []);
    } else if (currentPath) {
      blocks.get(currentPath)!.push(trimmed);
    }
  }

  // Aucun Cache-Control sur /*
  assert.equal(
    (blocks.get('/*') ?? []).some((h) => h.toLowerCase().startsWith('cache-control:')),
    false
  );

  // Pas de mise en cache des routes HTML sensibles et du Service Worker
  for (const p of [
    '/',
    '/index.html',
    '/connexion',
    '/inscription',
    '/mot-de-passe-oublie',
    '/reinitialiser-mot-de-passe',
    '/en-attente',
    '/configuration',
    '/app',
    '/app/*',
    '/super-admin',
    '/super-admin/*',
    '/sw.js',
  ]) {
    assert.ok(
      (blocks.get(p) ?? []).includes('Cache-Control: no-cache, no-store, must-revalidate'),
      `no-cache, no-store, must-revalidate manquant sur ${p}`
    );
  }

  // immutable uniquement sur les ressources fingerprintées (/assets/* et /workbox-*.js)
  for (const [pattern, hdrs] of blocks.entries()) {
    const hasImmutable = hdrs.some((h) => h.includes('immutable'));
    if (hasImmutable) {
      assert.ok(
        pattern === '/assets/*' || pattern === '/workbox-*.js',
        `immutable interdit sur ressource non fingerprintée: ${pattern}`
      );
    }
  }

  assert.ok(
    (blocks.get('/assets/*') ?? []).includes('Cache-Control: public, max-age=31536000, immutable')
  );
  assert.ok(
    (blocks.get('/workbox-*.js') ?? []).includes('Cache-Control: public, max-age=31536000, immutable')
  );
  assert.equal(
    (blocks.get('/icons/*') ?? []).some((h) => h.includes('immutable')),
    false
  );

  // Assetlinks et manifest PWA
  assert.ok(
    (blocks.get('/.well-known/assetlinks.json') ?? []).includes(
      'Content-Type: application/json; charset=utf-8'
    )
  );
  assert.ok(
    (blocks.get('/.well-known/assetlinks.json') ?? []).includes(
      'Access-Control-Allow-Origin: *'
    )
  );
  assert.ok(
    (blocks.get('/manifest.webmanifest') ?? []).includes(
      'Content-Type: application/manifest+json; charset=utf-8'
    )
  );
});

test('Cloudflare Pages: fallback SPA natif préservé (aucun 404.html racine ni règle boucle _redirects) et vrai 404 sous-dossiers', () => {
  assert.equal(fileExists('public/404.html'), false, 'public/404.html désactiverait le SPA fallback natif');

  const redirects = readFile('public/_redirects');
  const activeLines = redirects
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  assert.equal(activeLines.length, 0, '_redirects ne doit plus contenir de règle boucle /* ou :splat pour Cloudflare Pages');

  assert.equal(fileExists('public/icons/404.html'), true);
  assert.equal(fileExists('public/.well-known/404.html'), true);

  const viteConfig = readFile('vite.config.ts');
  assert.match(viteConfig, /globIgnores:\s*\[\s*'\*\*\/404\.html'\s*\]/);
  assert.match(viteConfig, /navigateFallbackDenylist:\s*\[\/\^\\\/\\\.well-known\\\//);

  // netlify.toml est préservé et opérationnel
  assert.equal(fileExists('netlify.toml'), true);
  const netlifyToml = readFile('netlify.toml');
  assert.match(netlifyToml, /from = "\/\*"/);
  assert.match(netlifyToml, /to = "\/index\.html"/);
});

test('Cloudflare Pages: TWA assetlinks.json, sécurité redirections Supabase et absence de dépendance Netlify', () => {
  const assetLinksRaw = readFile('public/.well-known/assetlinks.json');
  const assetLinks = JSON.parse(assetLinksRaw) as Array<{
    relation: string[];
    target: {
      namespace: string;
      package_name: string;
      sha256_cert_fingerprints: string[];
    };
  }>;

  assert.equal(assetLinks.length, 1);
  assert.equal(assetLinks[0].target.namespace, 'android_app');
  assert.equal(assetLinks[0].target.package_name, 'com.moubarackgh.comptoirpro');
  assert.deepEqual(assetLinks[0].target.sha256_cert_fingerprints, [
    'REMPLACER_PAR_EMPREINTE_SHA256_DU_CERTIFICAT_ANDROID',
  ]);

  assert.equal(fileExists('docs/MIGRATION_CLOUDFLARE_PAGES.md'), true);
  const guide = readFile('docs/MIGRATION_CLOUDFLARE_PAGES.md');
  assert.match(guide, /22\.23\.5/);
  assert.equal(guide.includes('20 ou 22'), false);
  assert.equal(/^[ \t]*-[ \t]+`https:\/\/\*\./m.test(guide), false);
  assert.equal(/^[ \t]*-[ \t]+`https:\/\/[^`]+\/\*\*`/m.test(guide), false);
  assert.match(guide, /VITE_SUPABASE_URL/);
  assert.match(guide, /VITE_SUPABASE_ANON_KEY/);
  assert.match(guide, /com\.moubarackgh\.comptoirpro/);
});

test('Build dist/: sortie statique prête pour Cloudflare Pages (si dist/ déjà généré)', () => {
  if (!fileExists('dist/index.html')) {
    return;
  }

  assert.equal(fileExists('dist/404.html'), false, 'dist/404.html ne doit jamais exister à la racine');
  assert.equal(fileExists('dist/_headers'), true);
  assert.equal(fileExists('dist/_redirects'), true);
  assert.equal(fileExists('dist/manifest.webmanifest'), true);
  assert.equal(fileExists('dist/sw.js'), true);
  assert.equal(fileExists('dist/.well-known/assetlinks.json'), true);
  assert.equal(fileExists('dist/.well-known/404.html'), true);
  assert.equal(fileExists('dist/assets/404.html'), true);
  assert.equal(fileExists('dist/icons/404.html'), true);

  const swJs = readFile('dist/sw.js');
  assert.equal(swJs.includes('404.html'), false, 'sw.js Workbox ne doit pas précacher 404.html');
});
