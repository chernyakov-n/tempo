// Локальная памятка для нового диалога. Без сети, токенов и доступа к личному плану.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { developmentBrief } from '../js/assistant/brief.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) =>
  execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

console.log(developmentBrief());
console.log('\nСостояние локальной копии');
try {
  const branch = git('branch', '--show-current') || 'detached HEAD';
  const commit = git('rev-parse', '--short', 'HEAD');
  const changes = git('status', '--porcelain', '--untracked-files=normal');
  console.log(
    `${branch} · ${commit} · ${changes ? 'есть несохранённые в Git изменения' : 'рабочее дерево чистое'}`,
  );
} catch {
  console.log('Состояние Git недоступно. Проверь исходники перед началом работы.');
}
const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
console.log('Офлайн-кэш ' + (worker.match(/tempo-v\d+/)?.[0] || 'не определён'));
console.log('Для проверки запусти node --experimental-vm-modules --test tests/tempo.test.cjs');
