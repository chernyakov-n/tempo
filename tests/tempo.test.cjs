const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

// Запускаем сам скрипт приложения. Внешние запросы и таймеры заменены локальными функциями.
const empty = () => ({ v: 1, meta: {}, projects: {}, items: {}, debts: {} });
async function app({
  date = '2027-01-11',
  data = empty(),
  fetch = () => {
    throw Error('Неожиданный сетевой запрос');
  },
} = {}) {
  const noop = () => {},
    nodes = {},
    storage = { 'tempo-data': JSON.stringify(data) };
  function querySelector(key) {
    return (nodes[key] ??= {
      value: '',
      textContent: '',
      style: {},
      events: {},
      querySelector,
      classList: { contains: () => false, add: noop, remove: noop, toggle: noop },
      setAttribute: noop,
      addEventListener(name, fn) {
        this.events[name] = fn;
      },
    });
  }
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [date + 'T12:00:00']));
    }
    static now() {
      return +new Clock();
    }
  }
  const context = {
    window: { addEventListener: noop },
    location: { hash: '' },
    navigator: {},
    history: {},
    scrollY: 0,
    document: {
      querySelector,
      querySelectorAll: () => [],
      addEventListener: noop,
      documentElement: querySelector('html'),
      body: querySelector('body'),
    },
    MutationObserver: class {
      observe() {}
    },
    Date: Clock,
    setTimeout: noop,
    setInterval: noop,
    clearTimeout: noop,
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => (storage[k] = v) },
    fetch,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
  };

  const sandbox = vm.createContext(context),
    modules = new Map();
  function load(url) {
    const key = url.href;
    if (!modules.has(key)) {
      modules.set(
        key,
        new vm.SourceTextModule(readFileSync(url, 'utf8'), { context: sandbox, identifier: key }),
      );
    }
    return modules.get(key);
  }
  const main = load(require('node:url').pathToFileURL(join(__dirname, '../js/main.js')));
  await main.link((path, parent) => load(new URL(path, parent.identifier)));
  await main.evaluate();
  const api = {};
  for (const module of modules.values()) {
    for (const key of Object.keys(module.namespace)) {
      Object.defineProperty(api, key, { get: () => module.namespace[key] });
    }
  }
  return new Proxy(
    { $: querySelector, storage, state: api },
    { get: (target, key) => target[key] ?? api[key] },
  );
}
const response = (data, sha = 'abc') => ({
  ok: true,
  json: async () => ({ sha, content: Buffer.from(JSON.stringify(data)).toString('base64') }),
});
const unpack = (req) => JSON.parse(Buffer.from(JSON.parse(req.body).content, 'base64'));
function gate() {
  let resolve;
  const wait = new Promise((r) => (resolve = r));
  return { resolve, wait };
}
test('Запись во время PUT сохраняется локально и уходит повторным PUT с новым SHA', async () => {
  let remote = empty(),
    writes = 0;
  const started = gate(),
    resume = gate();
  const a = await app({
    fetch: async (url, req) => {
      if (req.method === 'GET') return response(remote, 'sha' + writes);
      assert.equal(JSON.parse(req.body).sha, 'sha' + writes);
      if (!writes++) {
        started.resolve();
        await resume.wait;
      }
      remote = unpack(req);
      return response(remote);
    },
  });
  a.state.config.token = 'mock';
  a.putItem('a', { t: 'смета' });
  const uploading = a.sync(true);
  await started.wait;
  a.putItem('b', { t: 'монтаж' });
  a.deleteItem('a');
  await a.sync(true);
  resume.resolve();
  await uploading;
  assert.equal(writes, 2);
  assert.equal(remote.items.b.t, 'монтаж');
  assert.equal(remote.items.a.del, true);
  assert.deepEqual(JSON.parse(a.storage['tempo-data']), remote);
  assert.equal(a.state.dirty, 0);
});
test('Ошибка повторной отправки оставляет новые данные для следующей попытки', async () => {
  let writes = 0,
    remote = empty();
  const a = await app({
    fetch: async (url, req) => {
      if (req.method === 'GET') return response(remote);
      if (++writes === 1) a.putItem('b', { t: 'ещё задача' });
      if (writes === 2) throw Error('offline');
      remote = unpack(req);
      return response(remote);
    },
  });
  a.state.config.token = 'mock';
  a.putItem('a', { t: 'задача' });
  await a.sync(true);
  assert.ok(a.state.dirty);
  assert.equal(a.state.busy, false);
  assert.equal(JSON.parse(a.storage['tempo-data']).items.b.t, 'ещё задача');
  await a.sync(true);
  assert.equal(a.state.dirty, 0);
  assert.ok(remote.items.b);
});
test('При конфликте 409 сохраняются правки с обоих устройств', async () => {
  let remote = empty(),
    writes = 0;
  const a = await app({
    fetch: async (url, req) => {
      if (req.method === 'GET') return response(remote);
      if (!writes++) {
        remote.items.phone = { t: 'phone' };
        return { ok: false, status: 409 };
      }
      remote = unpack(req);
      return response(remote);
    },
  });
  a.state.config.token = 'mock';
  a.putItem('local', { t: 'local' });
  await a.sync(true);
  assert.deepEqual(Object.keys(remote.items).sort(), ['local', 'phone']);
});
test('Проверка подключения не меняет адрес и ключ автосинхронизации', async () => {
  const requests = [],
    resume = gate();
  const a = await app({
    fetch: async (url, req) => {
      requests.push([url.split('/')[5], req.method, req.headers.Authorization]);
      if (requests.length === 1) await resume.wait;
      return response(empty());
    },
  });
  a.state.config.token = 'mock';
  a.openSettings();
  a.$('#sr').value = 'trial';
  a.$('#sk').value = 'trial-token';
  const check = a.$('#stest').events.click();
  a.putItem('a', { t: 'тест' });
  await a.sync(true);
  resume.resolve();
  await check;
  assert.deepEqual(requests, [
    ['trial', 'GET', 'Bearer trial-token'],
    ['tempo-data', 'GET', 'Bearer mock'],
    ['tempo-data', 'PUT', 'Bearer mock'],
  ]);
});
test('Загрузка после старого отпуска включает 7 дней, настройки меняют период на 14', async () => {
  const a = await app();
  a.putItem('a', { t: 'в плане', d: '2027-01-11', h: 4 });
  a.putItem('b', { t: 'позже', d: '2027-01-18', h: 2 });
  a.head();
  assert.match(a.$('#ldt').textContent, /^4 ч .*30 ч/);
  a.openSettings();
  a.$('#shorizon').value = '14';
  a.$('#sfm').events.submit({ preventDefault() {} });
  assert.equal(a.state.database.meta.horizon, 14);
  assert.match(a.$('#ldt').textContent, /^6 ч .*60 ч/);
});
test('Отпуск ограничивает период, можно изменить или очистить обе даты', async () => {
  const a = await app({ date: '2026-12-23' });
  a.head();
  assert.match(a.$('#pct').textContent, /до отпуска/);
  assert.match(a.$('#ldt').textContent, /12 ч/);
  a.openSettings();
  a.$('#svfrom').value = '2026-12-23';
  a.$('#sfm').events.submit({ preventDefault() {} });
  assert.ok(a.$('#meter').hidden);
  a.openSettings();
  a.$('#svclear').events.click();
  a.$('#sfm').events.submit({ preventDefault() {} });
  assert.equal(a.$('#meter').hidden, false);
  assert.equal(a.state.planMeta.vacFrom, '');
});
test('Возврат последнего долга выводит проект из архива, отмена возвращает оплату', async () => {
  const data = empty();
  data.projects.p = { st: 'done', name: 'проект', money: 'unpaid' };
  data.debts.d = { p: 'p', dir: 'in', paid: 0, sum: 100, done: false, t: 'заказчик', cur: 'BYN' };
  const a = await app({ data }),
    toggle = (done) => a.saveDebt('d', { ...a.state.debtsById.d, done }, '');
  toggle(true);
  assert.equal(a.state.projectsById.p.st, 'arch');
  toggle(false);
  assert.equal(a.state.projectsById.p.money, 'unpaid');
  assert.equal(a.state.projectsById.p.st, 'done');
  assert.equal(a.state.projectsById.p.ar, '');
  a.undo();
  assert.equal(a.state.projectsById.p.money, 'paid');
  assert.equal(a.state.projectsById.p.st, 'arch');
  assert.ok(a.state.debtsById.d.done);
  a.saveDebt('d', { ...a.state.debtsById.d, done: false, paid: 50 }, '');
  assert.equal(a.state.projectsById.p.money, 'half');
});
test('Старый оплаченный проект с возвращённым долгом восстановлен до очистки архива', async () => {
  const data = empty();
  data.projects.p = { st: 'arch', ar: '2026-10-10', name: 'проект', money: 'paid' };
  data.debts.d = { p: 'p', dir: 'in', paid: 0, sum: 100, done: false, t: 'заказчик', cur: 'BYN' };
  const a = await app({ fetch: async () => response(data) });
  a.state.config.token = 'mock';
  await a.sync(true);
  assert.equal(a.state.projectsById.p.st, 'done');
  assert.equal(a.state.projectsById.p.money, 'unpaid');
  assert.ok(a.state.dirty);
});
test('Нет смешения дат и длительностей, включая ч и дроби', async () => {
  const a = await app({ date: '2026-12-23' });
  for (const [text, h, d = '2026-12-24'] of [
    ['завтра монтаж 1.5 часа', 1.5],
    ['завтра монтаж 1,5 часа', 1.5],
    ['завтра монтаж 2 ч', 2],
    ['завтра 2ч.', 2],
    ['завтра 3 часа', 3],
    ['завтра 5 часов', 5],
    ['завтра полчаса', 0.5],
    ['завтра монтаж 2 ч 31.02', 2],
    ['монтаж 1.5 ч 25.12', 1.5, '2026-12-25'],
    ['монтаж 15 января 2 часа', 2, '2027-01-15'],
    ['монтаж 1.5', 0, '2027-05-01'],
  ]) {
    const task = a.parse(text);
    assert.equal(task.d, d, text);
    assert.equal(task.h, h, text);
  }
});
test('Резервная копия без ключа, восстановление не перезаписывает живые записи', async () => {
  const a = await app();
  a.state.config.token = 'sensitive';
  a.putItem('a', { t: 'old' });
  a.putItem('b', { t: 'removed' });
  const copy = a.backupData();
  assert.ok(!copy.includes('sensitive'));
  a.putItem('a', { t: 'new' });
  a.deleteItem('b');
  const { next } = a.restorePlan(JSON.parse(copy));
  assert.equal(next.items.a.t, 'new');
  assert.equal(next.items.b.t, 'removed');
  assert.throws(() => a.restorePlan({ ...empty(), items: { bad: { t: 'bad', tm: '30:90' } } }));
});
test('Правки агента применяются только после подтверждения и поддерживают отмену', async () => {
  const a = await app();
  a.putItem('a', { t: 'монтаж', n: 'private-note', d: '2027-01-11' });
  const ctx = a.agentContext();
  assert.ok(!ctx.text.includes('private-note'));
  const plan = a.validatePlan({ ops: [{ op: 'update', ref: 't1', day: '2027-01-12' }] }, ctx);
  a.showPlan('перенеси монтаж на завтра', plan);
  assert.equal(a.state.activeItems.a.d, '2027-01-11');
  a.applyPlan();
  assert.equal(a.state.activeItems.a.d, '2027-01-12');
  a.undo();
  assert.equal(a.state.activeItems.a.d, '2027-01-11');
});
test('Без API можно перенести и завершить задачу. Неоднозначные команды пропускаются', async () => {
  const a = await app();
  a.putItem('m', { t: 'Монтаж ролика', d: '2027-01-11' });
  const plan = a.localPlan('Перенеси монтаж на пятницу');
  assert.equal(plan.acts[0].p.d, '2027-01-15');
  assert.equal(a.localPlan('Закрой монтаж').acts[0].p.done, true);
  a.putItem('n', { t: 'Монтаж тизера' });
  assert.equal(a.localPlan('закрой монтаж').acts.length, 0);
  assert.equal(a.localPlan('завтра монтаж 2 ч'), null);
});
test('Распределение учитывает сроки и часы, пропускает выходные, отпуск, чужие и фиксированные задачи', async () => {
  const data = empty();
  data.meta = { vacFrom: '2027-01-12', vacTo: '2027-01-12' };
  data.items = {
    fixed: { t: 'Встреча', tm: '10:00', d: '2027-01-11', h: 6 },
    shoot: { t: 'Съёмка', k: 'shoot', d: '2027-01-13' },
    delegated: { t: 'Макет', w: 'roma', h: 1 },
    expired: { t: 'Поздно', due: '2027-01-12', h: 1 },
    urgent: { t: 'Срочно', due: '2027-01-14', d: '2027-01-08', h: 4 },
    next: { t: 'Потом', h: 4, due: '2027-01-15' },
    weekend: { t: 'Нет места', h: 5 },
  };
  const a = await app({ data }),
    plan = a.localPlan('Причеши задачи на неделю');
  assert.equal(plan.acts.length, 2);
  assert.equal(plan.acts[0].id, 'urgent');
  assert.equal(plan.acts[0].p.d, '2027-01-14');
  assert.equal(plan.acts[1].id, 'next');
  assert.equal(plan.acts[1].p.d, '2027-01-15');
  assert.equal(a.state.activeItems.urgent.d, '2027-01-08');
  a.showPlan('Навести порядок', plan);
  a.applyPlan();
  assert.equal(a.state.activeItems.urgent.d, '2027-01-14');
  a.undo();
  assert.equal(a.state.activeItems.urgent.d, '2027-01-08');
});
test('Ручной обмен с ChatGPT не включает финансовые записи, ключи, заметки и поле заказчика', async () => {
  const data = empty();
  data.projects.p = { name: 'Проект', client: 'hidden-client', note: 'hidden-project' };
  data.items.a = { t: 'Смета', p: 'p', n: 'hidden-note' };
  data.debts.d = { t: 'hidden-debt', sum: 789, dir: 'in' };
  const a = await app({ data });
  a.state.config.token = 'hidden-token';
  a.state.config.oai = 'hidden-key';
  const session = a.chatRequest('Перенеси смету', 'req');
  assert.ok(!session.prompt.includes('hidden-'));
  const reply = JSON.stringify({ requestId: 'req', ops: [{ op: 'update', ref: 't1', day: '2027-01-15' }] });
  const plan = a.readChatReply(reply, session);
  assert.equal(plan.acts[0].p.d, '2027-01-15');
  assert.equal(a.state.activeItems.a.d, undefined);
  assert.throws(() => a.readChatReply(reply.replace('req"', 'other"'), session));
  assert.throws(() => a.readChatReply(reply.replace('update', 'delete'), session));
  assert.throws(() => a.readChatReply(reply.replace('2027-01-15', '2027-02-31'), session));
  a.showPlan('Перенеси смету', plan);
  a.putItem('a', { t: 'Смета исправлена' });
  assert.throws(() => a.readChatReply(reply, session));
  a.applyPlan();
  assert.equal(a.state.activeItems.a.d, undefined);
});
test('Режим без API отключает Groq и голосовой API даже при сохранённом ключе', async () => {
  const a = await app();
  a.state.config.oai = 'gsk_' + 'x'.repeat(30);
  a.openSettings();
  a.$('#noApi').checked = true;
  a.$('#sfm').events.submit({ preventDefault() {} });
  assert.equal(a.voiceKey(), '');
  assert.equal(a.groqEnabled(), false);
  await a.$('#stest').events.click();
  assert.match(a.$('#sst').textContent, /Groq отключён/);
  a.$('#noApi').checked = false;
  a.$('#sw').value = 'bad';
  await a.$('#stest').events.click();
  assert.match(a.$('#sst').textContent, /формата ключа/);
});
test('Остатки по людям считаются отдельно для каждой валюты и направления', async () => {
  const data = empty();
  const base = { t: 'Алексей Петров', dir: 'out', cur: 'USD', sum: 300, paid: 0 };
  data.debts = {
    a: { ...base, n: 'Съёмка' },
    b: { ...base, t: '  Алексей   ПЕТРОВ ', n: 'Монтаж', paid: 12.35 },
    c: { ...base, cur: 'BYN', sum: 250, paid: 50 },
    other: { ...base, t: 'Алексей Иванов', sum: 100, due: '2027-01-10' },
    incoming: { ...base, dir: 'in', sum: 20 },
    rental: { ...base, dir: 'rent', sum: 5 },
    closed: { ...base, done: true },
    removed: { ...base, del: true },
  };
  const a = await app({ data });
  const outgoing = a.debtGroups('out');
  assert.equal(outgoing.length, 2);
  assert.equal(outgoing[0].name, 'Алексей Иванов');
  assert.equal(outgoing[1].entries.length, 3);
  assert.equal(outgoing[1].totals.USD, 587.65);
  assert.equal(outgoing[1].totals.BYN, 200);
  assert.equal(a.debtGroups('in')[0].totals.USD, 20);
  assert.equal(a.debtGroups('rent')[0].totals.USD, 5);
  assert.equal(a.debtTotals('out', 'rent').USD, 692.65);
  assert.equal(a.debtTotals('out', 'rent').BYN, 200);
});
test('Раскрытие показывает проекты, сроки, заметки и оплату отдельных записей', async () => {
  const data = empty();
  data.projects.p = { name: 'Проект <А>', st: 'active', money: 'unpaid' };
  const base = { t: 'Студия & Ко', dir: 'in', cur: 'USD', p: 'p', sum: 100, paid: 0 };
  data.debts = {
    first: { ...base, n: 'Ролик', due: '2027-01-11' },
    second: { ...base, n: 'Тизер', sum: 200, paid: 50 },
  };
  const a = await app({ data });
  a.renderMoney();
  const html = a.$('#mlist').innerHTML;
  assert.equal((html.match(/class="debt-group"/g) || []).length, 1);
  assert.match(html, /<strong>Студия &amp; Ко<\/strong>/);
  assert.match(html, /2 долга/);
  assert.match(html, /срок сегодня/);
  assert.match(html, /250 \$/);
  assert.match(html, /Проект &lt;А&gt;/);
  assert.match(html, /Ролик/);
  assert.match(html, /Тизер/);
  assert.match(html, /вернули 50 \$ из 200 \$/);
  assert.equal((html.match(/data-mck/g) || []).length, 2);
  assert.equal((html.match(/data-med/g) || []).length, 2);
  a.saveDebt('first', { ...data.debts.first, done: true }, 'Закрыто');
  a.renderMoney();
  assert.equal(a.debtGroups('in')[0].totals.USD, 150);
  assert.doesNotMatch(a.$('#mlist').innerHTML, /data-mid="first"/);
  assert.match(a.$('#mdone').innerHTML, /data-mid="first"/);
  a.undo();
  assert.equal(a.debtGroups('in')[0].totals.USD, 250);
});
test('Кэш для работы без сети включает все модули и стили', () => {
  const sw = readFileSync(join(__dirname, '../sw.js'), 'utf8');
  for (const folder of ['js', 'css']) {
    const files = require('node:fs').readdirSync(join(__dirname, '..', folder), { recursive: true });
    for (const f of files.filter((x) => /\.(css|js)$/.test(x)))
      assert.ok(sw.includes('./' + folder + '/' + f.replaceAll('\\', '/')), f);
  }
});
