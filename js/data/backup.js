import { database, replaceData, persist } from './store.js';

import { CUR, MD } from '../core/money.js';
import { cents, withHistory } from '../core/payments.js';
import { validDate, validTime, today, $ } from '../core/common.js';
import { busy } from './sync.js';
import { render } from '../ui/navigation.js';

/* Резервная копия данных без настроек доступа. В импортируемом файле
   учитываем только записи, отсутствующие в текущем плане. */
function backupData() {
  const { projects, items, debts = {} } = database;
  return JSON.stringify({ v: 1, projects, items, debts }, null, 2);
}
function restorePlan(data) {
  const record = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const invalid = () => {
    throw new Error('Проверь формат резервной копии «Темпа».');
  };
  if (data?.v !== 1 || !record(data.projects) || !record(data.items)) invalid();
  const next = { ...database },
    counts = [];
  for (const key of ['projects', 'items', 'debts']) {
    const records = data[key] ?? {};
    if (!record(records)) invalid();
    next[key] = { ...database[key] };
    let count = 0;
    for (const [id, x] of Object.entries(records)) {
      if (!record(x) || id in Object.prototype || !id) invalid();
      if (x.del || (next[key][id] && !next[key][id].del)) continue;
      if (typeof x[key === 'projects' ? 'name' : 't'] !== 'string') invalid();
      if (x.c && !/^#[a-f0-9]{3,8}$/i.test(x.c)) invalid();
      if (x.client && typeof x.client !== 'string') invalid();
      if ([x.d, x.due, x.ar].some((d) => d && validDate(d) === null)) invalid();
      if (x.tm && validTime(x.tm) === null) invalid();
      if (x.h && (!Number.isFinite(+x.h) || +x.h < 0 || +x.h > 10000)) invalid();
      if (x.s && (!Array.isArray(x.s) || x.s.some((z) => typeof z?.t !== 'string'))) invalid();
      if (key === 'debts') {
        if (
          !Object.hasOwn(CUR, x.cur) ||
          !Object.hasOwn(MD, x.dir) ||
          !cents(x.sum) ||
          cents(x.paid ?? 0) > cents(x.sum) ||
          (x.n != null && typeof x.n !== 'string')
        )
          invalid();
        if (x.payments !== undefined) {
          if (!Array.isArray(x.payments)) invalid();
          const ids = new Set();
          for (const row of x.payments) {
            if (
              !record(row) ||
              typeof row.id !== 'string' ||
              !row.id ||
              ids.has(row.id) ||
              !Object.hasOwn(CUR, row.cur) ||
              validDate(row.date) === null ||
              (!row.date && !['prior', 'prior-close'].includes(row.id)) ||
              !cents(row.amount) ||
              (row.total != null && cents(row.total) < cents(row.amount)) ||
              (row.cancelled != null && typeof row.cancelled !== 'boolean') ||
              (row.revision != null && (!Number.isSafeInteger(row.revision) || row.revision < 0))
            )
              invalid();
            ids.add(row.id);
          }
          const checked = withHistory(x, x.payments);
          if (checked.paid !== x.paid || checked.done !== x.done) invalid();
        }
      }
      const restored = { ...x, u: Math.max(Date.now(), (next[key][id]?.u || 0) + 1) };
      if (key === 'projects' && restored.st === 'arch') restored.ar = today;
      next[key][id] = restored;
      count++;
    }
    counts.push(count);
  }
  return { next, counts };
}
$('#exportData').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([backupData()], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'tempo-' + today + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});
$('#importData').addEventListener('click', () => $('#backupFile').click());
$('#backupFile').addEventListener('change', async (e) => {
  const file = e.target.files[0],
    status = $('#restoreStatus');
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (busy) {
      status.textContent = 'Дождись завершения синхронизации и повтори.';
      return;
    }
    const { next, counts } = restorePlan(data);
    if (!counts.some(Boolean)) {
      status.textContent = 'Все записи уже есть в плане.';
      return;
    }
    if (
      !confirm(
        'Добавить из копии? Проектов — ' +
          counts[0] +
          ', задач — ' +
          counts[1] +
          ', долгов и доходов — ' +
          counts[2] +
          '. Изменения попадут в синхронизацию.',
      )
    )
      return;
    replaceData(next);
    persist(true);
    render();
    status.textContent = 'Записи восстановлены.';
  } catch {
    status.textContent = 'Не удалось прочитать копию. Выбери JSON из «Темпа».';
  }
});

export { backupData, restorePlan };
