import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const operation = process.argv[2];
const note = process.argv[3] ?? '版本更新';
if (!['patch', 'minor', 'major'].includes(operation)) throw new Error('用法：npm run version:bump -- patch|minor|major "说明"');

const files = ['package.json', 'src/backend/package.json', 'src/frontend/package.json'];
const packages = await Promise.all(files.map(async (path) => [path, JSON.parse(await readFile(resolve(path), 'utf8'))]));
const versions = new Set(packages.map(([, pkg]) => pkg.version));
if (versions.size !== 1) throw new Error('根、后端、前端 package.json 版本不一致');
const [major, minor, patch] = [...versions][0].split('.').map(Number);
const next = operation === 'major' ? `${major + 1}.0.0` : operation === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;

for (const [path, pkg] of packages) {
  pkg.version = next;
  await writeFile(resolve(path), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  const lockPath = resolve(path.replace('package.json', 'package-lock.json'));
  try {
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    lock.version = next;
    if (lock.packages?.['']) lock.packages[''].version = next;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const readmePath = resolve('README.md');
const readme = await readFile(readmePath, 'utf8');
await writeFile(readmePath, readme.replace(/\*\*当前版本：v\d+\.\d+\.\d+[^\n]*\*\*/, `**当前版本：v${next}（待验收）**`), 'utf8');

console.log(`v${next} — ${note}`);
