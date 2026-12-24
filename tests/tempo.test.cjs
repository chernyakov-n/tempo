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
  clipboard,
  bridge,
  page = {},
  // сколько миллисекунд прошло с полудня: тест двигает часы сам
  tick = { ms: 0 },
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
      style: { removeProperty: noop },
      events: {},
      querySelector,
      classList: { contains: () => false, add: noop, remove: noop, toggle: noop },
      setAttribute: noop,
      focus: noop,
      select: noop,
      blur: noop,
      addEventListener(name, fn) {
        this.events[name] = fn;
      },
    });
  }
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [+new Date(date + 'T12:00:00') + tick.ms]));
    }
    static now() {
      return +new Clock();
    }
  }
  const context = {
    window: { addEventListener: noop, webkit: bridge && { messageHandlers: { tempo: bridge } } },
    location: { hash: '', ...page },
    navigator: { clipboard },
    crypto: require('node:crypto').webcrypto,
    matchMedia: () => ({ matches: false }),
    confirm: () => true,
    history: {},
    scrollY: 0,
    scrollTo: noop,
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
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    performance: { now: () => 0 },
    localStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => (storage[k] = v) },
    fetch,
    AbortController,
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
    { $: querySelector, storage, state: api, window: context.window },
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
test('Список правок можно исправить до сохранения', async () => {
  const data = empty();
  data.projects = { a: { name: 'Кофейня', st: 'active' }, b: { name: 'Клип', st: 'active' } };
  data.items = {
    one: { t: 'Монтаж', p: 'a', d: '2027-01-11', h: 4 },
    two: { t: 'Монтаж', p: 'b', d: '2027-01-12' },
  };
  const a = await app({ data }),
    plan = () =>
      a.validatePlan(
        {
          ops: [
            { op: 'create', title: 'Абложки', project: 'p1', day: '2027-01-12', hours: 2 },
            { op: 'update', ref: 't1', done: 'yes', fact: 3 },
          ],
        },
        a.agentContext(),
      );
  const pl = plan(),
    [add, upd] = pl.acts;
  // новая задача: текст, проект, часы с запятой
  a.setField(add, 't', '  Обложки \n для сторис ');
  assert.equal(add.p.t, 'Обложки для сторис');
  assert.equal(a.setField(add, 'p', 'b'), true);
  a.setField(add, 'h', '1,5');
  a.setField(add, 'd', '2027-01-13');
  // агент закрыл не ту задачу: выбираем другую, правки переезжают
  assert.equal(a.setField(upd, 'id', 'two'), true);
  assert.deepEqual({ ...upd.p }, { f: 3, done: true });
  a.setField(upd, 'done', false);
  assert.deepEqual({ ...upd.p }, { f: 3 });
  a.showPlan('x', pl);
  a.applyPlan();
  const items = a.state.activeItems,
    made = Object.values(items).find((x) => x.t.startsWith('Обложки'));
  assert.deepEqual([made.p, made.h, made.d], ['b', 1.5, '2027-01-13']);
  assert.equal(items.two.f, 3);
  assert.ok(!items.two.done && !items.one.done && !items.one.f);
  // ошибки не дают применить, пустая правка пропускается
  const next = plan();
  a.setField(next.acts[0], 't', ' ');
  assert.equal(a.hasError(next.acts[0]), true);
  a.setField(next.acts[0], 't', 'Есть');
  a.setField(next.acts[0], 'h', 'много');
  assert.match(a.errorText(next.acts[0]), /число часов/);
  a.showPlan('x', next);
  const before = Object.keys(items).length;
  a.applyPlan();
  assert.equal(Object.keys(a.state.activeItems).length, before);
  a.setField(next.acts[0], 'h', '');
  assert.equal(a.setField(next.acts[0], 'p', '__new'), true);
  assert.equal(a.hasError(next.acts[0]), true);
  a.setField(next.acts[0], 'np', 'Новый клиент');
  a.setField(next.acts[1], 'done', false);
  a.setField(next.acts[1], 'f', '');
  assert.equal(a.isEmpty(next.acts[1]), true);
  a.applyPlan();
  const made2 = Object.values(a.state.activeItems).find((x) => x.t === 'Есть');
  assert.equal(a.state.projectsById[made2.p].name, 'Новый клиент');
  // названия из базы в разметке экранируются
  a.putItem('one', { t: '<img src=x>', p: 'a' });
  assert.ok(!a.editorHtml({ op: 'update', id: 'one', p: {}, sa: [], sd: [] }).includes('<img'));
});
test('Диктовка раскрывает строку команды, Enter отправляет', async () => {
  const sent = [],
    a = await app({ bridge: { postMessage: (m) => sent.push(m) } }),
    field = a.$('#qi'),
    box = a.$('#qa'),
    classes = new Set();
  box.classList.toggle = (name, on) => (on ? classes.add(name) : classes.delete(name));
  await a.$('#mic').events.click();
  assert.deepEqual([...classes].sort(), ['rec', 'wide']);
  a.window.__voice('partial', 'перенеси монтаж на пятницу');
  assert.equal(field.value, 'перенеси монтаж на пятницу');
  a.window.__voice('final', 'перенеси монтаж на пятницу и закрой смету');
  assert.equal(field.value, 'перенеси монтаж на пятницу и закрой смету');
  assert.ok(!classes.has('rec'));
  a.setCommand('');
  assert.equal(classes.size, 0);
  // Enter отправляет, Shift+Enter переносит строку
  let submits = 0,
    prevented = 0;
  box.requestSubmit = () => submits++;
  const key = (extra) => field.events.keydown({ key: 'Enter', preventDefault: () => prevented++, ...extra });
  key({ shiftKey: true });
  key({ isComposing: true });
  assert.deepEqual([submits, prevented], [0, 0]);
  key({});
  assert.deepEqual([submits, prevented], [1, 1]);
});
test('Громкость голоса: тишина не двигает кружок, громче — больше', async () => {
  const a = await app();
  for (let i = 0; i < 40; i++) a.loudness(-55);
  const [room, soft, normal, loud] = [-54, -42, -30, -16].map((db) => a.loudness(db));
  assert.equal(room, 0);
  assert.ok(soft > 0.05 && soft < normal && normal < loud, [soft, normal, loud].join());
  assert.ok(loud > 0.95 && loud <= 1);
  assert.equal(a.loudness(NaN), 0);
  assert.equal(a.loudness(20), 1);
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
test('Несколько команд и потраченные часы в одной фразе', async () => {
  const a = await app(); // понедельник, 11.01.2027
  a.putItem('m', { t: 'Монтаж ролика', d: '2027-01-11' });
  a.putItem('s', { t: 'Смета', d: '2027-01-11' });
  a.putItem('c', { t: 'Цветокор', d: '2027-01-11', due: '2027-01-12' });
  const run = (t) => {
    const p = a.localPlan(t);
    return p && Object.fromEntries(p.acts.map((x) => [x.id, { ...x.p }]));
  };
  const eq = (t, want) => assert.deepEqual(JSON.parse(JSON.stringify(run(t))), want, t);
  eq('монтаж на завтра, смету закрой, ушло полтора часа', { m: { d: '2027-01-12' }, s: { done: true, f: 1.5 } });
  eq('Закрой смету и перенеси монтаж на пятницу', { s: { done: true }, m: { d: '2027-01-15' } });
  eq('Закрой смету и монтаж', { s: { done: true }, m: { done: true } });
  eq('Закрой смету. Перенеси её на среду', { s: { done: true, d: '2027-01-13' } });
  eq('На монтаж ушло 2,5 часа', { m: { f: 2.5 } });
  eq('монтаж занял 3 часа 20 минут', { m: { f: 3.33 } });
  eq('Монтаж готов, потратил два с половиной часа', { m: { done: true, f: 2.5 } });
  eq('Перенеси монтаж на 20 января', { m: { d: '2027-01-20' } });
  eq('Перенеси монтаж на 25-е', { m: { d: '2027-01-25' } });
  eq('Смета готова', { s: { done: true } });
  // часть фразы не понята: остальное предлагаем, о пропуске говорим
  const partial = a.localPlan('Закрой смету, перенеси созвон на завтра');
  assert.equal(partial.acts.length, 1);
  assert.match(partial.reply, /созвон/);
  assert.match(a.localPlan('Перенеси цветокор на среду').reply, /позже срока/);
  assert.equal(a.localPlan('ушло 2 часа').acts.length, 0);
  // это новые задачи, а не команды
  for (const t of ['завтра монтаж 2 ч', 'Снять бэкстейдж на завтра, 3 часа', 'Созвон с Аней в пятницу', 'монтаж на завтра'])
    assert.equal(a.localPlan(t), null, t);
  a.showPlan('x', a.localPlan('смету закрой, ушло полтора часа'));
  a.applyPlan();
  assert.equal(a.state.activeItems.s.f, 1.5);
  assert.equal(a.state.activeItems.s.done, true);
});
test('Потраченные часы через ChatGPT и кнопка «Вставить ответ»', async () => {
  const data = empty();
  data.items.a = { t: 'Смета' };
  const a = await app({ data });
  const session = a.chatRequest('Смета 1,5 часа', 'req');
  const reply = (fact) => JSON.stringify({ requestId: 'req', ops: [{ op: 'update', ref: 't1', fact, done: 'yes' }] });
  const plan = a.readChatReply(reply(1.5), session);
  assert.equal(plan.acts[0].p.f, 1.5);
  assert.equal(plan.acts[0].p.done, true);
  assert.throws(() => a.readChatReply(reply(-1), session));
  assert.throws(() => a.readChatReply(reply('2'), session));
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
test('Памятка для разработки изолирована от плана, команда и ответ сохраняются при переключении', async () => {
  const copied = [],
    messages = [];
  const data = empty();
  data.projects.p = { name: 'private-project', client: 'private-client', note: 'private-note' };
  data.items.t = { t: 'private-task', p: 'p', n: 'private-note', s: [{ t: 'private-step' }] };
  data.debts.d = { t: 'private-debt', cur: 'USD', dir: 'in', sum: 12345, paid: 0 };
  const a = await app({
    data,
    bridge: { postMessage: (v) => messages.push(v) },
    clipboard: { writeText: async (text) => copied.push(text) },
    page: {
      protocol: 'https:',
      hostname: 'chernyakov-n.github.io',
      pathname: '/tempo/',
      search: '?q=private-query',
    },
  });
  a.config.token = 'private-token';
  a.config.oai = 'private-key';
  a.$('#qi').value = 'private-command';
  a.$('#chatOpen').events.click();
  const plan = a.$('#chatPrompt').value;
  assert.match(plan, /iPhone/);
  assert.match(plan, /на ближайшие 7 дней, по 2027-01-17/);
  assert.match(plan, /private-task/);
  assert.match(plan, /private-command/);
  assert.doesNotMatch(plan, /private-(key|token|debt|client|note|query)/);
  const response = JSON.stringify({
    requestId: plan.match(/"requestId":"([^"]+)"/)[1],
    ops: [{ op: 'update', ref: 't1', title: 'Предложение' }],
  });
  a.$('#chatResponse').value = response;
  a.$('#chatApp').events.click();
  assert.ok(a.$('#chatCheck').hidden && a.$('#chatAnswer').hidden);
  await a.$('#chatCopy').events.click();
  assert.match(copied[0], /Personal Team/);
  assert.match(copied[0], /7 дней/);
  assert.match(copied[0], /Мост приложения iPhone доступен/);
  assert.match(copied[0], /Открыта веб-версия с GitHub Pages/);
  assert.match(copied[0], /AGENTS.md/);
  assert.doesNotMatch(copied[0], /private-|12345|requestId|Предложение/);
  a.$('#chatForm').events.submit({ preventDefault() {} });
  assert.equal(a.$('#qi').value, 'private-command');
  a.$('#chatPlan').events.click();
  assert.equal(a.$('#chatResponse').value, response);
  assert.equal(a.$('#chatPrompt').value, plan);
  assert.equal(a.$('#chatCheck').hidden, false);
  await a.$('#chatCopy').events.click();
  assert.equal(copied[1], plan);
  a.$('#chatForm').events.submit({ preventDefault() {} });
  assert.equal(a.activeItems.t.t, 'private-task');
  assert.equal(a.dirty, 0);
  assert.deepEqual(messages, []);
  assert.match(a.$('#al').innerHTML, /Предложение/);
  a.config.token = '';
  a.applyPlan();
  assert.equal(a.activeItems.t.t, 'Предложение');
});
test('Срок профиля не ограничивает план, при запрете буфера доступно ручное копирование', async () => {
  const a = await app({
    data: { ...empty(), meta: { horizon: 14 } },
    page: { protocol: 'file:', pathname: '/private-folder/index.html' },
  });
  a.$('#chatOpen').events.click();
  const prompt = a.$('#chatPrompt').value;
  assert.match(prompt, /на ближайшие 14 дней, по 2027-01-24/);
  assert.match(prompt, /Наведи порядок в задачах на ближайшие 14 дней/);
  a.$('#chatApp').events.click();
  await a.$('#chatCopy').events.click();
  assert.match(a.$('#chatStatus').textContent, /вручную/);
  assert.match(a.$('#chatPrompt').value, /Открыт локальный файл/);
  assert.doesNotMatch(a.$('#chatPrompt').value, /private-folder/);
  a.close();
  assert.equal(a.$('#chatPrompt').value, '');
  a.$('#chatOpen').events.click();
  assert.match(a.$('#chatPrompt').value, /requestId/);
  assert.notEqual(a.$('#chatPrompt').value, prompt);
});
test('Вставка ответа с часами доступна только в «Мой план» и сохраняет предварительный просмотр', async () => {
  const buffer = gate();
  let reads = 0;
  const a = await app({
    data: { ...empty(), items: { t: { t: 'Задача' } } },
    clipboard: { readText: () => { reads++; return buffer.wait; } },
  });
  a.$('#chatOpen').events.click();
  const requestId = a.$('#chatPrompt').value.match(/"requestId":"([^"]+)"/)[1];
  const reading = a.$('#chatPaste').events.click();
  a.$('#chatApp').events.click();
  assert.ok(a.$('#chatPaste').hidden);
  buffer.resolve(JSON.stringify({ requestId, ops: [{ op: 'update', ref: 't1', fact: 2.5 }] }));
  await reading;
  await a.$('#chatPaste').events.click();
  assert.equal(reads, 1);
  assert.equal(a.$('#chatResponse').value, '');
  a.$('#chatPlan').events.click();
  assert.equal(a.$('#chatPaste').hidden, false);
  await a.$('#chatPaste').events.click();
  assert.equal(reads, 2);
  assert.equal(a.dirty, 0);
  assert.match(a.$('#al').innerHTML, /2,5 ч/);
  a.applyPlan();
  assert.equal(a.activeItems.t.f, 2.5);
});
test('Скрипт и кнопка используют общий текст о приложении', async () => {
  const a = await app();
  const output = require('node:child_process').execFileSync(
    process.execPath,
    [join(__dirname, '../scripts/context.mjs')],
    { encoding: 'utf8' },
  );
  assert.ok(output.startsWith(a.developmentBrief()));
  const worker = readFileSync(join(__dirname, '../sw.js'), 'utf8');
  assert.ok(output.includes(worker.match(/tempo-v\d+/)[0]));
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
  assert.match(a.$('#sst').textContent, /Groq отключены/);
  a.$('#noApi').checked = false;
  a.$('#sw').value = 'bad';
  await a.$('#stest').events.click();
  assert.match(a.$('#sst').textContent, /формата ключа/);
});
const LINK = 'https://tempo-agent.test.workers.dev/#' + 'k'.repeat(48);
test('Агент в облаке: запрос с паролем в заголовке, без заказчиков, заметок и долгов', async () => {
  const data = empty();
  data.projects.p = { name: 'Проект', client: 'hidden-client' };
  data.items.a = { t: 'Смета', p: 'p', n: 'hidden-note' };
  data.debts.d = { t: 'hidden-debt', sum: 789, dir: 'in' };
  const sent = [];
  let reply = { status: 200, body: { reply: 'ок', ops: [{ op: 'update', ref: 't1', done: 'yes', fact: 2 }] } };
  let fetchNow = null;
  const a = await app({
    data,
    fetch: async (url, init) => {
      if (fetchNow) return fetchNow();
      sent.push([url, init]);
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body };
    },
  });
  a.state.config.oai = LINK;
  assert.equal(a.agentEnabled(), true);
  assert.equal(a.voiceKey(), '');
  await a.runAgent('закрой смету, ушло 2 часа');
  const [url, init] = sent[0];
  assert.equal(url, 'https://tempo-agent.test.workers.dev/');
  assert.equal(init.headers.Authorization, 'Bearer ' + 'k'.repeat(48));
  assert.ok(!init.body.includes('hidden-') && !init.body.includes('kkkk'));
  assert.equal(a.state.activeItems.a.done, undefined);
  a.applyPlan();
  assert.equal(a.state.activeItems.a.done, true);
  assert.equal(a.state.activeItems.a.f, 2);
  reply = { status: 429, body: { error: 'limit' } };
  await a.runAgent('закрой смету');
  assert.match(a.$('#qs').innerHTML, /лимит на сегодня исчерпан/);
  // обрыв связи: один повтор, затем понятная ошибка
  const link = a.cloudLink(LINK);
  let tries = 0;
  const drop = (times) => async () => {
    if (++tries <= times) throw new TypeError('Load failed');
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  fetchNow = drop(1);
  assert.equal((await a.checkCloud(link)).ok, true);
  assert.equal(tries, 2);
  tries = 0;
  fetchNow = drop(9);
  await assert.rejects(a.checkCloud(link), /нет связи с облаком/);
  assert.equal(tries, 2);
  for (const bad of [LINK.replace('https', 'http'), LINK.replace('workers.dev', 'example.com'), LINK.slice(0, 50), 'https://x.workers.dev.evil.com/#' + 'k'.repeat(48)])
    assert.equal(a.cloudLink(bad), null, bad);
});
test('Облачная программа: пароль, лимиты, разные ответы модели', async () => {
  const worker = (await import('../cloud/worker.js')).default;
  const KEY = 'k'.repeat(48);
  const plan = { reply: 'ок', ops: [] };
  const call = async (run, { key = KEY, method = 'POST', body = { text: 'x', context: 'y' }, env = {} } = {}) => {
    const calls = [];
    const r = await worker.fetch(
      new Request('https://a.workers.dev/', {
        method,
        headers: { Authorization: 'Bearer ' + key },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      {
        AGENT_KEY: KEY,
        AI: { run: async (m, o) => (calls.push(o), run(calls.length)) },
        ...env,
      },
    );
    return { status: r.status, calls: calls.length, body: r.status === 204 ? null : await r.json() };
  };
  const never = () => assert.fail('модель вызвана без пароля');
  assert.equal((await call(never, { key: 'bad' })).status, 401);
  assert.equal((await call(never, { env: { AGENT_KEY: '' }, key: '' })).body.error, 'setup');
  assert.equal((await call(never, { env: { LIMIT: { limit: async () => ({ success: false }) } } })).body.error, 'often');
  assert.deepEqual((await call(never, { method: 'GET' })).body, { ok: true });
  assert.equal((await call(never, { method: 'OPTIONS' })).status, 204);
  assert.equal((await call(never, { body: { text: 1 } })).status, 400);
  assert.equal((await call(never, { body: { text: 'x', context: 'y'.repeat(90000) } })).status, 413);
  for (const out of [
    { response: plan },
    { response: JSON.stringify(plan) },
    { choices: [{ message: { content: '```json\n' + JSON.stringify(plan) + '\n```' } }] },
  ])
    assert.deepEqual((await call(() => out)).body, { mode: 'tasks', ...plan });
  // схему не приняли — второй заход без неё
  const retry = await call((n) => {
    if (n === 1) throw Error('5004: Invalid data');
    return { response: plan };
  });
  assert.equal(retry.calls, 2);
  assert.deepEqual(retry.body, { mode: 'tasks', ...plan, usage: { retry: true } });
  // раздел «Деньги»: своя инструкция и схема, неизвестный раздел не принимаем
  let asked;
  const money = await call(() => ({ response: plan }), {
    body: { mode: 'money', text: 'x', context: 'y' },
    env: { AI: { run: async (m, o) => ((asked = o), { response: plan }) } },
  });
  assert.equal(money.body.mode, 'money');
  assert.match(asked.messages[0].content, /раздел[^.]*«Деньги»/);
  assert.ok(JSON.stringify(asked.response_format).includes('payment'));
  for (const mode of ['other', 'toString', 1])
    assert.equal((await call(never, { body: { mode, text: 'x', context: 'y' } })).status, 400);
  const limit = await call(() => {
    throw Error('3036: You have used up your daily free allocation of 10,000 neurons.');
  });
  assert.deepEqual([limit.status, limit.calls, limit.body.error], [429, 1, 'limit']);
  assert.equal((await call(() => ({ response: 'не знаю' }))).body.error, 'unclear');
  assert.equal((await call(() => ({ choices: [{ finish_reason: 'length', message: {} }] }))).body.error, 'long');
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
const debt = { t: 'Студия', dir: 'out', cur: 'USD', sum: 300, paid: 0, done: false };
const submit = { preventDefault() {} };
test('Одна сумма по человеку даёт предварительный расчёт, одну запись в хранилище и общую отмену', async () => {
  const data = empty();
  data.debts = {
    a: { ...debt, n: 'Съёмка', o: 1 },
    b: { ...debt, n: 'Монтаж', o: 2 },
    c: { ...debt, sum: 250, o: 3 },
    d: { ...debt, cur: 'BYN' },
    e: { ...debt, dir: 'in' },
    f: { ...debt, t: 'Прокат' },
  };
  const a = await app({ data });
  const group = a.debtGroups('out')[0];
  a.openPayment({ dir: 'out', key: group.key });
  a.$('#payCurrency').value = 'USD';
  a.$('#payAmount').value = '400';
  a.$('#payDate').value = '2027-01-03';
  a.$('#payAmount').events.input();
  assert.match(a.$('#payPreview').innerHTML, /450 \$/);
  assert.equal(a.dirty, 0);
  a.$('#payForm').events.submit(submit);
  assert.equal(a.dirty, 1);
  const { a: first, b: second, c, d, e, f } = JSON.parse(a.storage['tempo-data']).debts;
  assert.deepEqual([first.paid, second.paid, c.paid, d.paid, e.paid, f.paid], [300, 100, 0, 0, 0, 0]);
  assert.equal(first.done, true);
  assert.equal(second.done, false);
  assert.equal(first.payments[0].id, second.payments[0].id);
  assert.equal(second.payments[0].date, '2027-01-03');
  assert.equal(second.payments[0].total, 400);
  const uploaded = JSON.parse(a.storage['tempo-data']);
  a.undo();
  const merged = a.merge(a.database, uploaded);
  assert.equal(merged.debts.a.done, false);
  assert.equal(merged.debts.b.paid, 0);
  assert.ok(merged.debts.a.payments[0].cancelled);
  assert.equal(a.debtGroups('out')[0].totals.USD, 850);
});
test('Срок, затем порядок добавления, точная сумма в копейках и защита от переплаты', async () => {
  const data = empty();
  data.debts = {
    last: { ...debt, o: 1 },
    second: { ...debt, sum: 0.3, paid: 0.1, o: 4, due: '2027-01-22' },
    first: { ...debt, sum: 0.1, o: 3, due: '2027-01-22' },
  };
  const a = await app({ data });
  const rows = a.debtGroups('out')[0].entries;
  const parts = a.allocatePayment(rows, 'USD', 0.3);
  assert.equal(parts[0].id, 'first');
  assert.equal(parts[1].id, 'second');
  assert.equal(parts[1].amount, 0.2);
  assert.equal(parts[1].remaining, 0);
  for (const amount of [0, -5, 0.005, 300.31, Infinity, NaN])
    assert.throws(() => a.allocatePayment(rows, 'USD', amount));
  assert.ok(Number.isNaN(a.parseAmount('1,001')));
  for (const d of ['', '2027-01-12', '2026-02-29']) assert.throws(() => a.recordPayment(debt, 10, d));
});
test('Частичный приход по двум проектам, полная оплата остатка, отмена и повторное открытие', async () => {
  const data = empty();
  const p = { name: 'Ролик', st: 'done', money: 'unpaid' };
  data.projects = { one: p, two: { ...p, name: 'Постер' } };
  data.debts = { a: { ...debt, dir: 'in', p: 'one' }, b: { ...debt, dir: 'in', p: 'two' } };
  const a = await app({ data });
  a.openPayment({ dir: 'in', key: a.debtGroups('in')[0].key });
  a.$('#payAmount').value = '350,25';
  a.$('#payForm').events.submit(submit);
  assert.equal(a.projectsById.one.st, 'arch');
  assert.equal(a.projectsById.two.money, 'half');
  a.openPayment({ id: 'b' });
  assert.equal(a.$('#payAmount').value, '249,75');
  a.$('#payForm').events.submit(submit);
  assert.equal(a.projectsById.two.st, 'arch');
  assert.equal(a.debtsById.b.payments.length, 2);
  a.reversePayment('b', a.debtsById.b.payments[1].id);
  assert.equal(a.debtsById.b.paid, 50.25);
  assert.equal(a.projectsById.two.st, 'done');
  assert.equal(a.projectsById.two.money, 'half');
  assert.equal(a.projectsById.one.st, 'arch');
  const cancelled = JSON.parse(a.backupData());
  a.undo();
  assert.equal(a.merge(cancelled, a.database).debts.b.paid, 300);
  assert.equal(a.projectsById.two.st, 'arch');
});
test('Правка долга сохраняет прошлые оплаты без вымышленных дат, включая закрытые долги', async () => {
  const data = empty();
  data.debts = { a: { ...debt, paid: 35 }, b: { ...debt, paid: 35, done: true } };
  const a = await app({ data });
  a.openDebt('a');
  assert.match(a.$('#paymentRows').innerHTML, /без даты/);
  assert.equal(a.$('#mc').disabled, true);
  a.$('#ms').value = '30';
  a.$('#mfm').events.submit(submit);
  assert.ok(a.$('#merr').textContent);
  assert.equal(a.dirty, 0);
  a.$('#ms').value = '100';
  a.$('#mn').value = 'Выезд';
  a.$('#mfm').events.submit(submit);
  assert.equal(a.debtsById.a.n, 'Выезд');
  assert.equal(a.rest(a.debtsById.a), 65);
  assert.equal(a.debtsById.a.payments[0].date, '');
  a.openDebt('b');
  a.$('#mfm').events.submit(submit);
  assert.equal(a.debtsById.b.paid, 300);
  a.reversePayment('b', 'prior-close');
  assert.equal(a.debtsById.b.paid, 35);
});
test('Синхронизация объединяет разные оплаты и исключает повтор одного платежа и переплату', async () => {
  const a = await app();
  const p = { st: 'done', name: 'Проект', money: 'half' };
  const x = { ...debt, dir: 'in', p: 'p' };
  const next = (n, id) => ({
    ...empty(),
    projects: { p },
    debts: { d: a.recordPayment(x, n, a.today, id) },
  });
  const phone = next(120, 'phone'),
    tablet = next(180, 'tablet');
  const merged = a.merge(phone, tablet);
  assert.equal(merged.debts.d.paid, 300);
  assert.equal(merged.projects.p.st, 'arch');
  assert.equal(a.merge(merged, phone).debts.d.payments.length, 2);
  assert.throws(() => a.merge(phone, next(190, 'other')));
  const restored = a.restorePlan(JSON.parse(JSON.stringify(merged)));
  assert.equal(restored.next.debts.d.payments.length, 2);
  merged.debts.d.payments[0].date = '2027-02-31';
  assert.throws(() => a.restorePlan(merged));
});
test('Изменение долга во время заполнения формы требует перепроверить сумму', async () => {
  const a = await app({ data: { ...empty(), debts: { d: debt } } });
  a.openPayment({ id: 'd' });
  a.putDebt('d', { ...debt, sum: 310 });
  a.$('#payForm').events.submit(submit);
  assert.match(a.$('#payError').textContent, /изменились/);
  assert.equal(a.debtsById.d.paid, 0);
  a.openDebt('d');
  a.putDebt('d', { ...debt, sum: 320 });
  a.$('#mfm').events.submit(submit);
  assert.match(a.$('#merr').textContent, /изменился/);
  assert.equal(a.debtsById.d.sum, 320);
});
test('Общий платёж и его отмена проходят синхронизацию, в том числе после повторной загрузки', async () => {
  let remote = {
      ...empty(),
      projects: { p: { name: 'Съёмка', money: 'unpaid', st: 'done' } },
      debts: { d: { ...debt, dir: 'in', p: 'p' }, e: { ...debt, dir: 'in', p: 'p' } },
    },
    writes = 0;
  const fetch = async (url, req) => {
    if (req.method === 'GET') return response(remote);
    remote = unpack(req);
    writes++;
    return response(remote);
  };
  const a = await app({ data: remote, fetch });
  a.config.token = 'mock';
  a.openPayment({ dir: 'in', key: a.debtGroups('in')[0].key });
  a.$('#payFull').events.click();
  a.$('#payForm').events.submit(submit);
  await a.sync(true);
  assert.equal(writes, 1);
  assert.equal(remote.projects.p.st, 'arch');
  assert.equal(remote.debts.d.payments[0].id, remote.debts.e.payments[0].id);
  const b = await app({ fetch });
  b.config.token = 'mock';
  await b.sync(true);
  assert.equal(b.debtsById.d.payments[0].amount, 300);
  assert.equal(b.debtsById.e.done, true);
  a.undo();
  await a.sync(true);
  assert.equal(writes, 2);
  await b.sync(true);
  assert.equal(b.debtTotals('in').USD, 600);
  assert.equal(b.projectsById.p.st, 'done');
  assert.equal(b.debtsById.d.payments[0].cancelled, true);
  assert.equal(b.debtsById.e.payments[0].cancelled, true);
  assert.equal(b.dirty, 0);
});
test('Кэш для работы без сети включает все модули и стили', () => {
  const sw = readFileSync(join(__dirname, '../sw.js'), 'utf8');
  for (const folder of ['js', 'css']) {
    const files = require('node:fs').readdirSync(join(__dirname, '..', folder), { recursive: true });
    for (const f of files.filter((x) => /\.(css|js)$/.test(x)))
      assert.ok(sw.includes('./' + folder + '/' + f.replaceAll('\\', '/')), f);
  }
});

/* ---------- деньги словами. Все имена и суммы вымышленные */
const SIDE = { in: 'they_owe_me', out: 'i_owe_them', rent: 'i_owe_rental' };
const moneyOp = ({ dir, ...o }) => ({
  op: 'payment', debt_side: SIDE[dir] || 'unknown', who: null, amount: null, all: false, paid: null,
  currency: 'none', date: null, what: null, project: null, ...o,
});
async function moneyApp(debts, projects = {}) {
  const data = { ...empty(), projects, debts };
  const a = await app({ data, page: { hash: '#money' } });
  a.plan = (...ops) => {
    const pl = a.validateMoney({ reply: '', ops: ops.map(moneyOp) }, a.moneyContext());
    a.runMoney(pl.acts);
    return pl;
  };
  a.apply = (...ops) => {
    a.showPlan('фраза', a.plan(...ops), a.moneyKit);
    a.applyPlan();
  };
  return a;
}
const owes = (t, sum, o = {}) => ({ t, dir: 'in', sum, cur: 'USD', paid: 0, done: false, due: '', p: '', n: '', ...o });
test('Деньги словами: в облако уходит только фраза, без списка долгов', async () => {
  const data = empty();
  data.projects.p = { name: 'Ролик', client: 'hidden-client', note: 'hidden-note' };
  data.items.i = { t: 'hidden-task', p: 'p' };
  data.debts.d = owes('hidden-debt', 78912, { n: 'hidden-what' });
  const sent = [];
  let reply = { mode: 'money', reply: '', ops: [moneyOp({ op: 'debt', dir: 'in', who: 'Петя', amount: 100, currency: 'USD' })] };
  const a = await app({
    data,
    page: { hash: '#money' },
    fetch: async (url, init) => (sent.push(init.body), { ok: true, status: 200, json: async () => reply }),
  });
  a.state.config.oai = LINK;
  await a.runAgent('Петя должен мне сто долларов');
  const body = JSON.parse(sent[0]);
  assert.equal(body.mode, 'money');
  assert.ok(!sent[0].includes('hidden-') && !sent[0].includes('78912'));
  assert.ok(body.context.includes('Ролик') && body.context.includes('2027-01-11'));
  assert.equal(Object.keys(a.debtsById).length, 1);
  a.applyPlan();
  const added = Object.values(a.debtsById).find((x) => x.t === 'Петя');
  assert.deepEqual([added.dir, added.sum, added.cur, added.paid, added.done], ['in', 100, 'USD', 0, false]);
  // облачная программа старой версии ответила бы задачами
  reply = { reply: '', ops: [] };
  await a.runAgent('Петя вернул сто');
  assert.match(a.$('#qs').innerHTML, /облачную программу нужно обновить/);
  assert.match(a.$('#qs').innerHTML, /data-plain="money"/);
});
test('Деньги словами: имя в другом падеже находим, похожие имена не путаем', async () => {
  const a = await moneyApp({
    p: owes('Петя', 100),
    m: owes('Марина', 100),
    m2: owes('Мария', 100),
    s1: owes('Саша Иванов', 100),
    s2: owes('Саша Петров', 100),
    r: owes('Рентал Свет', 200, { dir: 'rent' }),
  });
  const target = (o) => {
    const [x] = a.plan(o).acts;
    return x.r.err || x.r.target;
  };
  assert.equal(target({ who: 'Пети', all: true }), 'p');
  assert.equal(target({ who: 'петя', all: true }), 'p');
  assert.equal(target({ who: 'Марине', all: true }), 'm');
  assert.equal(target({ who: 'Марии', all: true }), 'm2');
  assert.equal(target({ who: 'Саша Петров', all: true }), 's2');
  assert.match(target({ who: 'Саша', all: true }), /Подходят несколько: Саша Иванов .*Саша Петров/);
  assert.match(target({ who: 'Макар', all: true }), /Не нашёл открытый долг: Макар/);
  assert.match(target({ all: true }), /чей это долг/);
  assert.equal(target({ dir: 'rent', who: 'Рентал', amount: 50 }), 'r');
  assert.equal(target({ dir: 'rent', amount: 50 }), 'r');
  assert.equal(target({ dir: 'out', who: 'Рентал', all: true }), 'r');
  assert.match(a.plan({ op: 'balance', dir: 'out', who: 'Рентал' }).reply, /Ренталу ты должен 200/);
  // направление назвали другое: чужой долг не подставляем
  assert.match(target({ dir: 'out', who: 'Петя', all: true }), /Не нашёл/);
});
test('Деньги словами: оплата по нескольким долгам, остаток, переплата, валюта и одна отмена', async () => {
  const a = await moneyApp(
    {
      late: owes('Анна', 300, { o: 1, p: 'p', n: 'Монтаж' }),
      soon: owes('Анна', 100, { o: 2, due: '2027-01-15', n: 'Съёмка клипа' }),
      byn: owes('Олег', 100, { cur: 'BYN' }),
    },
    { p: { name: 'Ролик', st: 'done', money: 'unpaid' } },
  );
  const err = (o) => a.plan(o).acts[0].r.err;
  assert.match(err({ who: 'Анна', amount: 500 }), /больше остатка: 400/);
  assert.match(err({ who: 'Анна', amount: 50, currency: 'EUR' }), /Оплата в EUR, а долг в USD/);
  assert.match(err({ who: 'Анна' }), /Укажи сумму/);
  assert.match(err({ who: 'Анна', amount: 50, date: '2027-01-12' }), /не позднее сегодняшней/);
  assert.equal(err({ who: 'Олег', amount: 50, currency: 'rubles' }), '');
  assert.equal(a.plan({ who: 'Анна', amount: 50, what: 'съёмку клипа' }).acts[0].r.target, 'soon');
  a.apply({ who: 'Анна', dir: 'in', amount: 250, date: '2027-01-10' }, { who: 'Олег', all: true });
  assert.equal(a.debtsById.soon.done, true);
  assert.equal(a.debtsById.late.paid, 150);
  assert.equal(a.debtsById.late.payments[0].id, a.debtsById.soon.payments[0].id);
  assert.equal(a.debtsById.late.payments[0].date, '2027-01-10');
  assert.equal(a.debtsById.late.payments[0].total, 250);
  assert.equal(a.debtsById.byn.done, true);
  assert.equal(a.projectsById.p.money, 'half');
});
test('Деньги словами: «одолжил мне» и «занял у меня» проверяем по словам', async () => {
  const a = await moneyApp({});
  const side = (text, dir, ...more) => {
    const ops = [{ op: 'debt', dir, who: 'Игорь', amount: 5, currency: 'USD' }, ...more].map(moneyOp);
    return a.validateMoney({ ops }, a.moneyContext(), text).acts[0].v.dir;
  };
  for (const text of ['Игорь одолжил мне 5', 'мне Игорь одолжил 5', 'Лена дала мне 5 в долг', 'мне дали в долг 5'])
    assert.equal(side(text, 'in'), 'out', text);
  for (const text of ['Игорь занял у меня 5', 'у меня Игорь взял 5', 'Лена одолжила у меня 5'])
    assert.equal(side(text, 'out'), 'in', text);
  // обычные фразы и несколько долгов сразу остаются за моделью
  for (const text of ['Игорь должен мне 5', 'занял у Игоря 5', 'одолжил Игорю 5', 'мне нужно отдать 5'])
    for (const dir of ['in', 'out']) assert.equal(side(text, dir), dir, text);
  assert.equal(side('Игорь одолжил мне 5, а Лена заняла 3', 'in', { op: 'debt', dir: 'in', who: 'Лена', amount: 3 }), 'in');
});
test('Деньги словами: вторая запись видит результат первой, снятая галочка не считается', async () => {
  const a = await moneyApp({ d: owes('Петя', 100) });
  const pl = a.plan({ who: 'Петя', amount: 80 }, { who: 'Петя', amount: 80 });
  assert.equal(pl.acts[0].r.err, '');
  assert.match(pl.acts[1].r.err, /больше остатка: 20/);
  pl.acts[0].on = false;
  a.runMoney(pl.acts);
  assert.equal(pl.acts[1].r.err, '');
  a.apply({ op: 'debt', dir: 'out', who: 'Лена', amount: 40, currency: 'EUR' }, { who: 'Лена', dir: 'out', amount: 15 });
  const lena = Object.values(a.debtsById).find((x) => x.t === 'Лена');
  assert.deepEqual([lena.dir, lena.sum, lena.paid, lena.cur], ['out', 40, 15, 'EUR']);
});
test('Деньги словами: новый долг, подстановка валюты, повтор и неполные данные', async () => {
  const a = await moneyApp({ d: owes('Петя', 100, { u: 5 }), r: owes('Свет и звук', 50, { dir: 'rent', cur: 'BYN', u: 1 }) });
  const one = (o) => a.plan({ op: 'debt', ...o }).acts[0];
  assert.match(one({ dir: 'in', amount: 5, currency: 'USD' }).r.err, /кто или кому/);
  assert.match(one({ who: 'Ира', amount: 5, currency: 'USD' }).r.err, /кто кому должен/);
  assert.match(one({ who: 'Ира', dir: 'in', currency: 'USD' }).r.err, /сумму больше нуля/);
  assert.match(one({ who: 'Ира', dir: 'in', amount: 5, currency: 'other' }).r.err, /Выбери валюту/);
  assert.match(one({ who: 'Ира', dir: 'in', amount: 5, paid: 6, currency: 'USD' }).r.err, /больше, чем сумма/);
  assert.match(one({ who: 'Ира', dir: 'in', amount: 5 }).r.warn[0], /валюту ты не уточнил, поставил USD/);
  assert.equal(one({ who: 'Ира', dir: 'in', amount: 5, currency: 'rubles' }).v.cur, 'BYN');
  assert.match(one({ who: 'петя', dir: 'in', amount: 100, currency: 'USD' }).r.warn[0], /уже есть/);
  assert.equal(one({ who: 'Рентал', dir: 'rent', amount: 5, currency: 'BYN' }).v.who, 'Свет и звук');
  a.apply({ op: 'debt', who: 'петя', dir: 'in', amount: 30.5, paid: 10, currency: 'USD', date: '2027-01-15', what: 'Аренда' });
  const x = Object.values(a.debtsById).find((y) => y.sum === 30.5);
  assert.deepEqual([x.t, x.paid, x.due, x.n, x.payments.length], ['Петя', 10, '2027-01-15', 'Аренда', 1]);
});
test('Деньги словами: исправить, удалить, спросить остаток, выбрать долг вручную', async () => {
  const a = await moneyApp({
    d: owes('Петя', 200, { due: '2027-01-13', paid: 50 }),
    e1: owes('Анна', 10, { n: 'Свет' }),
    e2: owes('Анна', 20, { n: 'Звук' }),
    o: owes('Олег', 70, { dir: 'out', cur: 'BYN' }),
  });
  assert.equal(a.plan({ op: 'change', who: 'Петя', amount: 200 }).acts[0].r.empty, true);
  assert.match(a.plan({ op: 'change', who: 'Петя', amount: 40 }).acts[0].r.err, /больше долга/);
  assert.match(a.plan({ op: 'change', who: 'Анна', amount: 40 }).acts[0].r.err, /несколько долгов/);
  a.apply({ op: 'change', who: 'Петя', amount: 250, date: '2027-01-15' });
  assert.deepEqual([a.debtsById.d.sum, a.debtsById.d.due, a.debtsById.d.paid], [250, '2027-01-15', 50]);
  const pick = a.plan({ op: 'delete', who: 'Анна' });
  assert.match(pick.acts[0].r.err, /несколько долгов/);
  a.moneyKit.setField(pick.acts[0], 'target', 'e2');
  a.showPlan('удали', pick, a.moneyKit);
  a.applyPlan();
  assert.equal(a.debtsById.e2, undefined);
  assert.equal(a.database.debts.e2.del, true);
  assert.ok(a.debtsById.e1);
  const say = (o) => a.plan({ op: 'balance', ...o }).reply.replace(/\s/g, ' ');
  assert.match(say({}), /Тебе должны 210 \$.*Ты должен 70 Br/);
  assert.match(say({ who: 'Олега' }), /Олег: ты должен 70 Br/);
  assert.match(say({ who: 'Игорь' }), /нет/);
  // данные успели измениться — старый список не применяем
  a.showPlan('x', a.plan({ who: 'Петя', all: true }), a.moneyKit);
  a.putDebt('d', { ...a.debtsById.d, sum: 300 });
  a.applyPlan();
  assert.equal(a.debtsById.d.done, false);
});

const bar = (html, id) => html.split('data-id="' + id + '"')[1]?.split('</div>')[0] ?? '';
test('Две задачи проекта собираются в одну полосу, единственная остаётся отдельной', async () => {
  const data = empty();
  data.projects = {
    a: { name: 'Кофейня', c: '#b9a6ee', st: 'active', u: 1 },
    b: { name: 'Пекарня', c: '#f2a1a1', st: 'active', u: 1 },
  };
  const task = (t, p, d, o, more) => ({ t, p, d, o, h: 2, w: 'me', k: 'work', u: 1, ...more });
  data.items = {
    i1: task('Туториал', 'a', '2027-01-12', 1),
    i2: task('Монтаж', 'b', '2027-01-12', 2, { tm: '10:00' }),
    i3: task('Обложка', 'a', '2027-01-12', 3),
    i4: task('Без проекта 1', '', '2027-01-12', 4),
    i5: task('Без проекта 2', '', '2027-01-12', 5),
  };
  const a = await app({ data });
  a.renderDay('2027-01-12');
  const html = a.$('#dlist').innerHTML;
  // название проекта в группе не повторяется
  assert.equal(html.match(/<details/g).length, 1);
  assert.match(html, /data-gr="day:a"><summary.*?<b>4<small> ч<\/small><\/b>.*?<b class="nm">Кофейня<\/b>.*?2 задачи/);
  assert.equal(html.match(/Кофейня/g).length, 1);
  const group = html.slice(html.indexOf('<details'), html.indexOf('</details>'));
  assert.ok(group.includes('data-id="i1"') && group.includes('data-id="i3"'));
  assert.match(bar(html, 'i2'), /<b class="nm">Пекарня<\/b><span class="tt">Монтаж<\/span>/);
  for (const id of ['i2', 'i4', 'i5']) assert.ok(!group.includes(`data-id="${id}"`));
  // дело с временем стоит первым; крупного дела и «Начать» на другом дне нет
  assert.ok(html.indexOf('data-id="i2"') < html.indexOf('data-id="i1"'));
  assert.ok(!html.includes('class="hero') && !html.includes('data-run'));
});
test('Крупно стоит следующее по часам дело, остальные задачи проекта под ним, хвосты в конце', async () => {
  const data = empty();
  data.projects = {
    a: { name: 'Кофейня', c: '#b9a6ee', st: 'active', u: 1 },
    b: { name: 'Пекарня', c: '#f2a1a1', st: 'active', u: 1 },
  };
  const task = (t, p, d, o, more) => ({ t, p, d, o, h: 2, w: 'me', k: 'work', u: 1, ...more });
  data.items = {
    old: task('Старый долг', 'b', '2027-01-08', 1, { tm: '09:00' }),
    i1: task('Туториал', 'a', '2027-01-11', 2, { tm: '9:30' }),
    i2: task('Монтаж', 'b', '2027-01-11', 3, { tm: '14:00' }),
    i3: task('Обложка', 'a', '2027-01-08', 4),
    r: task('Тизер', 'b', '2027-01-11', 5, { w: 'roma' }),
  };
  const a = await app({ data });
  a.renderDay('2027-01-11');
  let html = a.$('#dlist').innerHTML;
  assert.match(html, /^<section class="hero"[^>]*data-id="i1".*?Дальше, стояло на 9:30/);
  assert.match(html, /Ещё 1 задача, 1 хвост/);
  assert.ok(html.indexOf('data-id="i2"') < html.indexOf('data-id="old"'));
  assert.ok(html.indexOf('У Ромы') < html.indexOf('data-id="r"'));
  assert.equal(a.$('#dl').textContent, '4 ч из 6, хвосты 4 ч');
  // «Другое» предлагает следующее, а когда обошли все — начинает сначала
  const hero = () => (a.renderDay('2027-01-11'), a.$('#dlist').innerHTML.match(/class="hero[^>]*data-id="(\w+)"/)[1]);
  const seen = [];
  for (let n = 0; n < 5; n++) {
    seen.push(hero());
    a.skip(seen.at(-1));
  }
  assert.deepEqual(seen, ['i1', 'i2', 'old', 'i3', 'i1']);
});
test('На дорожке дня и в неделе видны проекты', async () => {
  const data = empty();
  data.projects = { a: { name: 'Кофейня', c: '#b9a6ee', st: 'active', u: 1 } };
  const task = (t, tm, h) => ({ t, p: 'a', d: '2027-01-11', tm, h, w: 'me', k: 'work', u: 1 });
  data.items = { i1: task('Туториал', '10:00', 2), i2: task('Звонок', '11:00', 0.5) };
  const a = await app({ data });
  a.renderDay('2027-01-11');
  const track = a.$('#track').innerHTML;
  assert.equal(track.match(/<span>Кофейня<\/span>/g).length, 2);
  // дела пересекаются по времени и делят высоту
  assert.equal(track.match(/height:50\.00%/g).length, 2);
  assert.match(track, /<b style="[^"]*">12:00<\/b>/);
  a.renderCalendar('week', a.parseDay('2027-01-11'));
  // один раз над двумя задачами дня
  assert.equal(a.$('#grid').innerHTML.match(/class="pr"[^>]*>Кофейня</g).length, 1);
  // прежний пастельный цвет показывается ярким, в данных он прежний
  assert.ok(track.includes('--c:#c7b2ff') && !track.includes('#b9a6ee'));
  assert.equal(a.projectsById.a.c, '#b9a6ee');
});

/* ---------- учёт времени */
const HOUR = 36e5;
async function timerApp(items) {
  const data = empty(),
    tick = { ms: 0 };
  for (const [id, x] of Object.entries(items))
    data.items[id] = { t: id, p: '', d: '2027-01-11', h: 2, w: 'me', k: 'work', u: 1, ...x };
  const a = await app({ data, tick });
  a.after = (h) => (tick.ms += h * HOUR);
  a.hero = () => {
    a.renderDay('2027-01-11');
    return a.$('#dlist').innerHTML.split('</section>')[0].replaceAll('\u00a0', ' ');
  };
  return a;
}
test('Время дела пишется в факт: одно дело идёт, прежнее встаёт на паузу', async () => {
  const a = await timerApp({ one: {}, two: { f: 1 } });
  a.startTask('one');
  assert.match(a.hero(), /Сейчас, до 14:00.*ещё 2 ч.*Готово.*Позже/);
  a.after(0.5);
  a.startTask('two');
  assert.deepEqual([a.activeItems.one.run, a.activeItems.one.f], ['', 0.5]);
  // у второго дела час уже потрачен
  assert.match(a.hero(), /data-id="two".*Сейчас, до 13:30.*ещё 1 ч/);
  a.after(4 / 3);
  assert.match(a.hero(), /\+20 мин/);
  a.updateTask('two', { ...a.activeItems.two, done: true });
  assert.deepEqual([a.activeItems.two.run, a.activeItems.two.f], ['', 2.33]);
  assert.match(a.hero(), /data-id="one".*На паузе.*ушло 30 мин из 2 ч.*Продолжить/);
});
test('Забытый отсчёт не записывает ночь, а правка часов не сбивает идущее дело', async () => {
  const a = await timerApp({ one: {}, two: {} });
  a.startTask('one');
  a.after(20);
  assert.match(a.hero(), /забыл остановить\?/);
  a.pauseTask('one');
  assert.equal(a.activeItems.one.f, 2);
  a.startTask('two');
  a.after(1);
  // «ушло 3 часа» словами: дальше отсчёт идёт от трёх часов
  a.putItem('two', { ...a.activeItems.two, f: 3 });
  a.after(0.5);
  a.pauseTask('two');
  assert.equal(a.activeItems.two.f, 3.5);
});
