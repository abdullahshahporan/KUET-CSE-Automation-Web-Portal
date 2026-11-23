const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const migrations = fs.readdirSync(path.join(root, 'supabase/migrations'))
  .filter(name => name.endsWith('.sql')).sort()
  .map(name => `supabase/migrations/${name}`);
const paths = [...migrations, 'database/cms_baseline.sql', 'database/cms_security_boundary.sql'];
const files = paths.map(relative => {
  const text = fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');
  return { path: relative, sha256: createHash('sha256').update(text).digest('hex') };
});
const manifest = {
  release: '0.2.0',
  description: 'Complete public SQL release; SHA-256 over UTF-8 SQL normalized from CRLF to LF.',
  files,
};
fs.writeFileSync(path.join(root, 'docs/migration-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Recorded ${migrations.length} academic migrations and ${files.length - migrations.length} CMS files.`);
