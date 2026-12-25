// Sets the app version everywhere: node scripts/bump-version.mjs 0.2.0
//   git commit -am "Bump version to 0.2.0" && git tag v0.2.0 && git push --follow-tags
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  process.stderr.write('usage: node scripts/bump-version.mjs <x.y.z>\n');
  process.exit(1);
}
const root = new URL('../', import.meta.url);
const edit = (file, re, to) => {
  const url = new URL(file, root);
  const text = readFileSync(url, 'utf8');
  if (!re.test(text)) throw new Error(`no version found in ${file}`);
  writeFileSync(url, text.replace(re, to));
};
edit('Cargo.toml', /^version = ".*"$/m, `version = "${version}"`);
edit('package.json', /"version": ".*?"/, `"version": "${version}"`);
edit('apps/desktop/package.json', /"version": ".*?"/, `"version": "${version}"`);
execFileSync('cargo', ['update', '--workspace', '--offline'], { cwd: root, stdio: 'inherit' });
process.stdout.write(`ModelBridge ${version}\n`);
