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
  cfg,
  page = {},
  // сколько миллисекунд прошло с полудня: тест двигает часы сам
  tick = { ms: 0 },
  fetch = () => {
    throw Error('Неожиданный сетевой запрос');
  },
} = {}) {
  const noop = () => {},
    listeners = [],
    timers = [],
    storage = { 'tempo-data': JSON.stringify(data) };
  // у копии экрана свои узлы: соседний день не должен задевать настоящий
  const screen = () => {
    const nodes = {},
      find = (key) => (nodes[key] ??= node(find));
    return find;
  };
  function node(querySelector) {
    return {
      value: '',
      textContent: '',
      offsetWidth: 400,
      style: { removeProperty: noop },
      events: {},
      parts: [],
      querySelector,
      cloneNode: () => node(screen()),
      append(...list) {
        this.parts.push(...list);
      },
      remove() {
        this.removed = true;
      },
      classList: { contains: () => false, add: noop, remove: noop, toggle: noop },
      setAttribute: noop,
      focus: noop,
      select: noop,
      blur: noop,
      addEventListener(name, fn) {
        this.events[name] = fn;
      },
    };
  }
  const querySelector = screen();
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [+new Date(date + 'T12:00:00') + tick.ms]));
    }
    static now() {
      return +new Clock();
    }
  }
  const context = {
    window: { addEventListener: noop, __tempoCfg: cfg, webkit: bridge && { messageHandlers: { tempo: bridge } } },
    location: { hash: '', ...page },
    navigator: { clipboard },
    crypto: require('node:crypto').webcrypto,
    matchMedia: () => ({ matches: false }),
    confirm: () => true,
    history: {},
    scrollY: 0,
    scrollTo: noop,
    document: {
      querySelector: (key) => (key === '.ov.on' ? null : querySelector(key)),
      querySelectorAll: () => [],
      createElement: () => node(screen()),
      addEventListener: (name, fn) => listeners.push([name, fn]),
      documentElement: querySelector('html'),
      body: querySelector('body'),
    },
    MutationObserver: class {
      observe() {}
    },
    Date: Clock,
    setTimeout: (fn) => (timers.push(fn), timers.length),
    setInterval: noop,
    clearTimeout: (n) => delete timers[n - 1],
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
    {
      $: querySelector,
      storage,
      state: api,
      window: context.window,
      // событие на всей странице: жесты слушают document
      // таймеры сами не идут: тест доводит анимацию до конца, когда нужно
      wait: () => timers.splice(0).forEach((fn) => fn?.()),
      emit: (name, e) => listeners.forEach(([n, fn]) => n === name && fn(e)),
    },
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
  const data = { ...empty(), meta: { vacFrom: '2026-12-25', vacTo: '2027-01-09' } };
  const a = await app({ date: '2026-12-23', data });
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
test('Диктовка: полоса ведёт от записи к проверке, Enter отправляет', async () => {
  const { a, sent, field, modes, status } = await dictation(),
    box = a.$('#qa');
  await a.$('#mic').events.click();
  assert.deepEqual([modes(), status()], ['band rec', 'Слушаю']);
  a.window.__voice('partial', 'перенеси монтаж на пятницу');
  assert.equal(field.value, 'перенеси монтаж на пятницу');
  await a.$('#vt').events.click();
  assert.deepEqual([modes(), sent.at(-1).on], ['band busy', false]);
  a.window.__voice('final', 'перенеси монтаж на пятницу и закрой смету');
  assert.equal(field.value, 'перенеси монтаж на пятницу и закрой смету');
  assert.deepEqual([modes(), status(), a.$('#vt').textContent], ['band', 'Проверь текст', 'Ещё']);
  a.window.__voice('partial', 'лишнее');
  assert.equal(field.value, 'перенеси монтаж на пятницу и закрой смету');
  // «Ещё» дописывает к сказанному, отправленная фраза закрывает полосу
  await a.$('#vt').events.click();
  a.window.__voice('final', 'и созвон на вторник');
  assert.equal(field.value, 'перенеси монтаж на пятницу и закрой смету и созвон на вторник');
  a.setCommand('');
  assert.deepEqual([modes(), status()], ['', '']);
  // ничего не расслышал: полоса закрывается и говорит почему
  await a.$('#mic').events.click();
  a.window.__voice('final', '');
  assert.equal(modes(), '');
  assert.match(status(), /не расслышал/);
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
/* приложение на iPhone с выдуманным микрофоном */
async function dictation(more) {
  const sent = [],
    a = await app({ bridge: { postMessage: (m) => sent.push(m) }, ...more }),
    classes = new Set();
  a.$('#cmd').classList.toggle = (name, on) => (on ? classes.add(name) : classes.delete(name));
  return {
    a,
    sent,
    field: a.$('#qi'),
    modes: () => [...classes].sort().join(' '),
    status: () => a.$('#qs').textContent,
  };
}
test('Диктовка: крестик стирает, опоздавший текст не возвращается, новая запись ждёт прошлую', async () => {
  const { a, sent, field, modes } = await dictation();
  await a.$('#mic').events.click();
  a.window.__voice('partial', 'не то');
  a.$('#vx').events.click();
  assert.deepEqual([field.value, modes(), sent.at(-1).on], ['', '', false]);
  assert.equal(a.$('#tt').textContent, 'Текст стёрт');
  // сразу нажал микрофон: старая запись ещё закрывается
  const starts = () => sent.filter((m) => m.t === 'voice' && m.on).length;
  await a.$('#mic').events.click();
  assert.equal(starts(), 1);
  a.$('#tu').events.click(); // тост прошлой записи уже убран
  assert.equal(field.value, '');
  a.window.__voice('final', 'не то');
  assert.deepEqual([field.value, modes(), starts()], ['', 'band rec', 2]);
  a.window.__voice('final', 'то');
  assert.equal(field.value, 'то');
  // стёртое можно вернуть
  a.$('#vx').events.click();
  a.$('#tu').events.click();
  assert.deepEqual([field.value, modes()], ['то', 'band']);
});
test('Диктовка: «Отправить» во время записи не ждёт, а с Whisper сначала расшифровывает', async () => {
  const send = (a) => a.$('#qa').events.submit({ preventDefault() {} }),
    live = await dictation();
  await live.a.$('#mic').events.click();
  send(live.a); // слов ещё нет: запись продолжается
  assert.equal(live.modes(), 'band rec');
  live.a.window.__voice('partial', 'купить свет');
  send(live.a);
  assert.deepEqual([live.field.value, live.modes()], ['', '']);
  live.a.window.__voice('final', 'купить свет');
  assert.equal(live.field.value, '');

  const w = await dictation({ cfg: { token: '', oai: 'sk-' + 'x'.repeat(20) } });
  await w.a.$('#mic').events.click();
  assert.equal(w.modes(), 'band blind rec');
  send(w.a);
  assert.equal(w.sent.at(-1).on, false);
  w.a.window.__voice('busy');
  assert.equal(w.status(), 'Расшифровываю и отправлю…');
  w.a.window.__voice('final', 'купить свет');
  assert.equal(w.field.value, '');
  assert.ok(!w.modes().includes('band'));
});
test('След голоса: столбик на каждое значение, громче — выше', async () => {
  const a = await app();
  assert.equal(a.traceLine([0, 1]), 'M0 13.5h4v3h-4zM8 0h4v30h-4z');
});
test('Громкость голоса: тишина не двигает след, громче — больше', async () => {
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
test('Распределение учитывает сроки и часы, пропускает выходные, отпуск, чужие и фиксированные задачи', async () => {
  const data = empty();
  data.meta = { vacFrom: '2027-01-12', vacTo: '2027-01-12' };
  data.items = {
    fixed: { t: 'Встреча', k: 'meet', tm: '10:00', d: '2027-01-11', h: 7 },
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
test('Навести порядок: хвосты и перегруженные дни переносятся вместе с задачами, у которых стоит время', async () => {
  const run = async (items, meta = {}, tick) => {
    const data = empty();
    data.meta = meta;
    data.projects = { p: { name: 'Кофейня', st: 'active' } };
    data.items = items;
    const a = await app({ data, tick }),
      plan = a.arrange();
    return [Object.fromEntries(Array.from(plan.acts, (x) => [x.id, { ...x.p }])), plan.reply, a, plan];
  };
  // хвост со временем и с прошедшим сроком едет на ближайший свободный день, время сбрасывается
  const [tails, note, a, plan] = await run({
    old: { t: 'Титры', p: 'p', k: 'send', d: '2027-01-08', tm: '13:00', h: 3 },
    late: { t: 'Цвет', due: '2027-01-08', d: '2027-01-07', h: 4 },
    call: { t: 'Созвон', k: 'meet', d: '2027-01-08', h: 1 },
    now: { t: 'Идёт сейчас', d: '2027-01-08', h: 1, run: 1 },
  });
  assert.deepEqual(tails, { late: { d: '2027-01-11' }, old: { d: '2027-01-12', tm: '' } });
  assert.match(note, /время начала сбросится/);
  a.showPlan('Навести порядок', plan);
  a.applyPlan();
  assert.deepEqual([a.activeItems.old.d, a.activeItems.old.tm], ['2027-01-12', '']);
  a.undo();
  assert.deepEqual([a.activeItems.old.d, a.activeItems.old.tm], ['2027-01-08', '13:00']);
  // из перегруженного дня уходит то, что ждёт дольше; срочное и встреча остаются
  const [full] = await run({
    due: { t: 'Сдать сегодня', d: '2027-01-11', due: '2027-01-11', tm: '10:00', h: 4 },
    meet: { t: 'Встреча', k: 'meet', d: '2027-01-11', tm: '15:00', h: 1 },
    far: { t: 'Подождёт', d: '2027-01-11', tm: '16:00', h: 3 },
  });
  assert.deepEqual(full, { far: { d: '2027-01-12', tm: '' } });
  // при равных сроках уходит задача короче. У прежней «Сдачи» срок — её день: он сохраняется, позже него нельзя
  const [send] = await run({
    a: { t: 'Ролик', k: 'send', d: '2027-01-13', h: 4 },
    b: { t: 'Титры', d: '2027-01-13', due: '2027-01-13', h: 5 },
  });
  assert.deepEqual(send, { a: { d: '2027-01-11', due: '2027-01-13' } });
  // места нет: задачи остаются в своих днях и названы в ответе
  const [none, why] = await run(
    { a: { t: 'Монтаж', p: 'p', d: '2027-01-11', h: 9 }, b: { t: 'Титры', p: 'p', d: '2027-01-08', h: 2.5 } },
    { vacFrom: '2027-01-12', vacTo: '2027-01-20' },
  );
  assert.deepEqual(none, {});
  assert.match(why, /Подходящих переносов нет.*Не нашлось места до срока — 2, это 11,5 ч: .*Кофейня: Монтаж.*Дней с перегрузкой остаётся — 1/);
  // вечером на сегодня уже ничего не ставим
  const [evening] = await run({ a: { t: 'Титры', d: '2027-01-08', h: 3 } }, {}, { ms: 5 * 36e5 });
  assert.deepEqual(evening, { a: { d: '2027-01-12' } });
});
test('Памятка для разработки печатается без личных данных', () => {
  const output = require('node:child_process').execFileSync(
    process.execPath,
    [join(__dirname, '../scripts/context.mjs')],
    { encoding: 'utf8' },
  );
  assert.match(output, /AGENTS.md/);
  assert.match(output, /Personal Team/);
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
  assert.deepEqual((await call(never, { method: 'GET' })).body, { ok: true, chat: 'free' });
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
  // общая оплата стоит под списком долгов
  assert.ok(html.indexOf('data-pay-group') > html.lastIndexOf('data-mck'));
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
test('«Уже вернули» можно дописать прямо в долге: разница становится оплатой с датой', async () => {
  const data = empty();
  data.debts = { d: { ...debt, dir: 'in', sum: 500 } };
  const a = await app({ data });
  a.openDebt('d');
  assert.ok(!a.$('#mpd').readOnly);
  a.$('#mpd').value = '200';
  a.$('#mpd').events.input();
  assert.equal(a.$('#initialDateField').hidden, false);
  assert.match(a.$('#debtBalance').textContent, /300 \$/);
  a.$('#initialDate').value = '2027-01-08';
  a.$('#mfm').events.submit(submit);
  assert.equal(a.debtsById.d.paid, 200);
  assert.deepEqual([a.debtsById.d.payments[0].amount, a.debtsById.d.payments[0].date], [200, '2027-01-08']);
  // второй раз записывается только прибавка, прежняя оплата цела
  a.openDebt('d');
  assert.equal(a.$('#mpd').value, '200');
  a.$('#mpd').value = '350';
  a.$('#mfm').events.submit(submit);
  assert.deepEqual(Array.from(a.debtsById.d.payments, (p) => p.amount), [200, 150]);
  a.openDebt('d');
  a.$('#mpd').value = '100';
  a.$('#mfm').events.submit(submit);
  assert.match(a.$('#merr').textContent, /в истории/);
  assert.equal(a.debtsById.d.paid, 350);
  // несохранённая сумма не теряется молча при переходе к оплате
  a.$('#payFromEditor').events.click();
  assert.match(a.$('#merr').textContent, /Сначала сохрани/);
});
test('Окно оплаты: сумму можно вписать поверх остатка, переключатель меняется сам', async () => {
  const a = await app({ data: { ...empty(), debts: { d: { ...debt, dir: 'in', sum: 500 } } } });
  a.openPayment({ id: 'd' });
  assert.ok(!a.$('#payAmount').readOnly);
  assert.equal(a.$('#payAmount').value, '500');
  a.$('#payAmount').value = '200';
  a.$('#payAmount').events.input();
  assert.match(a.$('#payPreview').innerHTML, /300 \$/);
  a.$('#payForm').events.submit(submit);
  assert.equal(a.debtsById.d.paid, 200);
  a.openPayment({ id: 'd' });
  a.$('#payPartial').events.click();
  a.$('#payAmount').value = '300';
  a.$('#payAmount').events.input();
  a.$('#payForm').events.submit(submit);
  assert.equal(a.debtsById.d.done, true);
});
const fill = (a, o) => {
  for (const [key, value] of Object.entries(o)) a.$('#income' + key).value = value;
};
test('Доходы: оплаты долгов попадают в свой месяц, отмена их убирает, чужие долги не считаются', async () => {
  const data = empty();
  const pay = (id, date, amount, o = {}) => ({ id, date, amount, total: amount, cur: 'USD', ...o });
  data.projects.p = { name: 'Ролик <1>', st: 'active', money: 'unpaid' };
  data.debts = {
    a: { ...debt, dir: 'in', t: 'Студия & Ко', p: 'p', sum: 500, paid: 300, payments: [pay('1', '2026-12-29', 100), pay('2', '2027-01-04', 200)] },
    b: { ...debt, dir: 'in', t: 'Кафе', cur: 'BYN', sum: 50.5, paid: 50.5, done: true, payments: [pay('3', '2027-01-05', 50.5, { cur: 'BYN' }), pay('4', '2027-01-05', 9, { cur: 'BYN', cancelled: true })] },
    out: { ...debt, sum: 70, paid: 70, done: true, payments: [pay('5', '2027-01-05', 70)] },
    gone: { del: true },
  };
  const a = await app({ data });
  const totals = () => JSON.parse(JSON.stringify(a.incomeBy(a.incomeRows(), 7).map((g) => [g.key, g.totals])));
  assert.deepEqual(totals(), [['2027-01', { BYN: 50.5, USD: 200 }], ['2026-12', { USD: 100 }]]);
  a.renderIncome();
  const html = a.$('#incomeList').innerHTML;
  assert.match(html, /Январь/);
  assert.match(html, /Студия &amp; Ко/);
  assert.match(html, /Ролик &lt;1&gt; · часть от 500 \$/);
  assert.match(html, /<h3>2026<\/h3>/);
  assert.match(a.$('#incomeTop').innerHTML, /2027 год/);
  assert.match(a.$('#incomeTop').innerHTML, /Ещё должны: 200 \$/);
  a.openPayment({ id: 'a' });
  a.$('#payForm').events.submit(submit);
  assert.deepEqual(totals()[0], ['2027-01', { BYN: 50.5, USD: 400 }]);
  a.undo();
  assert.deepEqual(totals()[0], ['2027-01', { BYN: 50.5, USD: 200 }]);
});
test('Доход вручную: записать, поправить, удалить, вернуть. Старая версия его не теряет', async () => {
  const data = empty();
  data.projects = {
    p: { name: 'Клип', st: 'done', money: 'unpaid' },
    q: { name: 'Реклама', st: 'active', money: 'unpaid' },
  };
  const a = await app({ data });
  a.openIncome();
  a.$('#incomeForm').events.submit(submit);
  assert.match(a.$('#incomeError').textContent, /больше нуля/);
  fill(a, { Sum: '1 200,50', Cur: 'USD', Date: '2026-11-15', Note: 'Монтаж', Project: 'q' });
  a.$('#incomeProject').events.change();
  assert.equal(a.$('#incomeWho').value, 'Реклама');
  a.$('#incomeForm').events.submit(submit);
  const [id, x] = Object.entries(a.debtsById)[0];
  assert.deepEqual([x.inc, x.done, x.sum, x.payments[0].date, x.t], [true, true, 1200.5, '2026-11-15', 'Реклама']);
  assert.equal(a.projectsById.q.money, 'half');
  // в долгах его нет, а проект без суммы по-прежнему просит её указать
  a.renderMoney();
  assert.equal(a.$('#mdone').innerHTML, '');
  assert.match(a.$('#mlist').innerHTML, /data-mp="q"/);
  assert.equal(a.debtGroups('in').length, 0);

  const before = JSON.parse(a.storage['tempo-data']);
  a.openIncome(id, x.payments[0].id);
  fill(a, { Sum: '900', Cur: 'EUR', Date: '2026-12-01', Who: 'Пётр' });
  a.$('#incomeForm').events.submit(submit);
  const y = a.debtsById[id];
  assert.deepEqual([y.t, y.sum, y.paid, y.cur, y.payments.length, y.payments[0].date], ['Пётр', 900, 900, 'EUR', 1, '2026-12-01']);
  // на другом устройстве остался прежний вид: побеждает поздняя правка, в любом порядке
  for (const merged of [a.merge(before, a.database), a.merge(a.database, before)])
    assert.deepEqual([merged.debts[id].sum, merged.debts[id].payments[0].cur], [900, 'EUR']);
  assert.equal(a.restorePlan(JSON.parse(a.backupData())).counts.length, 3);

  a.openIncome(id, y.payments[0].id);
  a.$('#incomeDelete').events.click();
  assert.ok(a.debtsById[id]);
  a.$('#incomeDelete').events.click();
  assert.equal(a.debtsById[id], undefined);
  assert.equal(a.database.debts[id].del, true);
  a.undo();
  assert.equal(a.debtsById[id].sum, 900);

  a.openIncome();
  fill(a, { Sum: '300', Cur: 'USD', Who: 'Клип', Project: 'p' });
  a.$('#incomeProject').events.change();
  assert.equal(a.$('#incomePaidField').hidden, false);
  a.$('#incomePaid').checked = true;
  a.$('#incomeForm').events.submit(submit);
  assert.deepEqual([a.projectsById.p.money, a.projectsById.p.st], ['paid', 'arch']);
  a.undo();
  assert.deepEqual([a.projectsById.p.money, a.projectsById.p.st], ['unpaid', 'done']);
});
test('Доход от того, кто должен: предлагает списать с долга, чтобы деньги не посчитались дважды', async () => {
  const a = await app({ data: { ...empty(), debts: { d: { ...debt, dir: 'in', sum: 500, t: 'Нора' } } } });
  a.openIncome();
  assert.equal(a.$('#incomeMatch').hidden, true);
  fill(a, { Sum: '200', Cur: 'USD', Who: ' нора ', Date: '2027-01-09' });
  a.$('#incomeWho').events.input();
  assert.equal(a.$('#incomeMatch').hidden, false);
  a.$('#incomeToDebt').events.click();
  assert.equal(a.$('#payAmount').value, '200');
  a.$('#payForm').events.submit(submit);
  assert.deepEqual([a.debtsById.d.paid, a.debtsById.d.payments[0].date], [200, '2027-01-09']);
  assert.equal(Object.keys(a.debtsById).length, 1);
});
test('Оплату долга можно поправить: сумма, день, общий платёж по нескольким долгам', async () => {
  const data = empty();
  data.debts = { a: { ...debt, dir: 'in', sum: 100, o: 1 }, b: { ...debt, dir: 'in', sum: 300, o: 2 } };
  const a = await app({ data });
  a.openPayment({ dir: 'in', key: a.debtGroups('in')[0].key });
  a.$('#payAmount').value = '250';
  a.$('#payAmount').events.input();
  a.$('#payForm').events.submit(submit);
  const before = JSON.parse(a.storage['tempo-data']),
    pay = a.debtsById.b.payments[0].id;
  a.openIncome('b', pay);
  assert.equal(a.$('#incomeSum').value, '150');
  a.$('#incomeSum').value = '301';
  a.$('#incomeForm').events.submit(submit);
  assert.match(a.$('#incomeError').textContent, /не больше 300 \$/);
  fill(a, { Sum: '120', Date: '2027-01-02' });
  a.$('#incomeForm').events.submit(submit);
  const [x, y] = [a.debtsById.a, a.debtsById.b];
  assert.deepEqual([x.paid, y.paid, x.done, y.done], [100, 120, true, false]);
  assert.deepEqual([x.payments[0].total, y.payments[0].total], [220, 220]);
  assert.deepEqual([x.payments[0].date, y.payments[0].date], ['2027-01-02', '2027-01-02']);
  assert.equal(a.merge(before, a.database).debts.b.paid, 120);
  a.undo();
  assert.equal(a.debtsById.b.paid, 150);
  assert.equal(a.merge(a.database, before).debts.b.paid, 150);
  // отменить оплату можно из той же формы
  a.openIncome('b', pay);
  a.$('#incomeDelete').events.click();
  assert.equal(a.debtsById.b.paid, 0);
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
  assert.ok(html.indexOf('Делегировано') < html.indexOf('data-id="r"'));
  assert.match(html, /data-id="r".*?<span class="sh">Рома<\/span>/);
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
  data.items = { i1: task('Туториал', '10:00', 2), i2: task('Звонок', '11:00', 0.5), i3: task('Отчёт', '18:30', 0.5) };
  const a = await app({ data });
  a.renderDay('2027-01-11');
  const track = a.$('#track').innerHTML;
  assert.equal(track.match(/<span>Кофейня<\/span>/g).length, 3);
  // дела пересекаются по времени и делят высоту
  assert.equal(track.match(/height:50\.00%/g).length, 2);
  assert.match(track, /<b style="[^"]*">12:00<\/b>/);
  // на каждую параллельную задачу дорожка становится выше, у короткой название стоит рядом
  assert.match(track, /class="clips" style="--n:2"/);
  assert.equal(track.match(/class="clip par"/g).length, 1);
  assert.match(track, /class="clip par sm"[^>]*--r:\d{3,}%/);
  // справа места нет (конец дня): название остаётся внутри
  assert.match(track, /class="clip"[^>]*18:30/);
  a.renderCalendar('week', a.parseDay('2027-01-11'));
  // один раз над всеми задачами дня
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

/* ---------- поручения, форма и быстрые действия */
test('Порученное другому не идёт в нагрузку, видно в «Делегировано» и не теряется после своего дня', async () => {
  const data = empty();
  data.projects = { a: { name: 'Кофейня', st: 'active' } };
  data.items = {
    mine: { t: 'Монтаж', p: 'a', d: '2027-01-11', h: 3, w: 'me', k: 'work' },
    old: { t: 'Титры', p: 'a', d: '2027-01-08', h: 5, w: 'roma', k: 'work' },
    kit: { t: 'Обложка', p: 'a', d: '2027-01-11', h: 5, w: 'Вера', k: 'work' },
    shot: { t: 'Съёмка меню', p: 'a', d: '2027-01-09', k: 'shoot' },
    away: { t: 'Репортаж', d: '2027-01-12', k: 'shoot', w: 'Вера' },
  };
  const a = await app({ data });
  assert.equal(a.load('2027-01-11'), 3);
  // чужая съёмка мой день не занимает
  assert.equal(a.cap('2027-01-12').n, 6);
  a.renderDay('2027-01-11');
  const html = a.$('#dlist').innerHTML,
    given = html.slice(html.indexOf('Делегировано'));
  assert.match(given, /data-id="old".*?с 8 янв · Титры.*?>Рома</);
  assert.match(given, /data-id="kit".*?>Вера</);
  assert.ok(!given.includes('data-id="shot"') && html.includes('data-id="shot"'));
  // имя из старой записи и новое пишутся одинаково, забрать себе можно
  a.assignTask('mine', ' вера ');
  assert.equal(a.activeItems.mine.w, 'Вера');
  assert.equal(a.load('2027-01-11'), 0);
  a.undo();
  assert.equal(a.activeItems.mine.w, 'me');
  a.assignTask('old', 'me');
  assert.equal(a.activeItems.old.w, 'me');
  a.renderProjects();
  assert.match(a.$('#given').innerHTML, /Делегировано.*Обложка · Вера/);
});
test('Поручить словами: агентом, строкой команды и в списке правок', async () => {
  const data = empty();
  data.items = {
    a: { t: 'Смета', w: 'me' },
    b: { t: 'Монтаж', w: 'Петя' },
    c: { t: 'Титры', w: 'roma' },
  };
  const a = await app({ data }),
    ctx = a.agentContext(),
    who = (ref, w) => a.validatePlan({ ops: [{ op: 'update', ref, who: w }] }, ctx).acts[0]?.p.w;
  assert.match(ctx.text, /"who":"Петя"/);
  assert.equal(who('t1', 'петя'), 'Петя');
  assert.equal(who('t1', 'Лена'), 'Лена');
  assert.equal(who('t2', 'me'), 'me');
  // ничего не меняется: прежний исполнитель, «не трогать» старой программы, её же «roma»
  for (const [ref, w] of [['t1', 'me'], ['t2', 'Петя'], ['t3', 'roma'], ['t1', 'keep'], ['t1', null]])
    assert.equal(who(ref, w), undefined, ref + w);
  assert.equal(who('t1', 'roma'), 'Рома');
  // без агента: известное имя в любом падеже, незнакомое — после «поручи»
  assert.equal(a.parse('Поручи Пете обложку на завтра').w, 'Петя');
  assert.equal(a.parse('обложка на Пете').w, 'Петя');
  assert.equal(a.parse('Поручи Лене обложку').w, 'Лене');
  for (const t of ['Позвонить Пете', 'Отдать смету на проверку', 'монтаж на завтра']) assert.equal(a.parse(t).w, 'me', t);
  const act = { op: 'update', id: 'a', p: {}, sa: [], sd: [] };
  a.setField(act, 'w', 'петя');
  assert.equal(act.p.w, 'Петя');
  a.setField(act, 'w', '');
  assert.equal(act.p.w, undefined);
});
test('Значения по умолчанию от агента не забирают порученное, не меняют тип и не открывают закрытое', async () => {
  const data = empty();
  data.items = {
    a: { t: 'Монтаж', w: 'Петя', k: 'ops', d: '2027-01-11' },
    b: { t: 'Смета', w: 'me', k: 'work', d: '2027-01-11', done: true },
  };
  const a = await app({ data }),
    ctx = a.agentContext(),
    ref = Object.fromEntries(Object.entries(ctx.tr).map(([k, id]) => [id, k])),
    p = (id, text, extra) =>
      a.validatePlan({ ops: [{ op: 'update', ref: ref[id], who: 'me', kind: 'work', done: 'no', ...extra }] }, ctx, text).acts[0]?.p;
  assert.deepEqual({ ...p('a', 'монтаж перенеси на вторник', { day: '2027-01-12' }) }, { d: '2027-01-12' });
  assert.deepEqual({ ...p('b', 'на смету ушло два часа', { fact: 2 }) }, { f: 2 });
  // прямая просьба проходит
  assert.equal(p('a', 'монтаж сделаю сам').w, 'me');
  assert.equal(p('a', 'забери монтаж у Пети').w, 'me');
  assert.equal(p('b', 'верни смету в работу').done, false);
  assert.equal(p('a', 'монтаж это обычная работа').k, 'work');
});
test('Тип задачи угадывается по словам, прежняя «Сдача» читается как монтаж со сроком', async () => {
  const data = empty();
  data.projects = { p: { name: 'Кофейня', st: 'active' } };
  data.items = {
    old: { t: 'Ролик', p: 'p', d: '2027-01-13', w: 'me', k: 'send', h: 2 },
    call: { t: 'Созвон с кофейней', p: 'p', d: '2027-01-11', w: 'me', k: 'ops', h: 1 },
  };
  const a = await app({ data });
  for (const [text, kind, project] of [
    ['Монтаж ролика', 'work'], ['Запустить генерации', 'work'], ['', 'work'],
    ['Съёмка меню', 'shoot'], ['Материал съёмки → на диск', 'ops'], ['Монтаж съёмки', 'work'],
    ['Съёмка встречи выпускников', 'shoot'], ['Созвон по съёмке', 'meet'], ['Встреча с Петей', 'meet'],
    ['Смета и договор', 'ops'], ['Позвонить в прокат', 'ops'], ['Записаться к стоматологу', 'life'],
    ['Забрать сына из садика', 'life'], ['Папка с исходниками', 'work'], ['Семь кадров', 'work'],
    ['Детская линейка: обложка', 'work', true], ['Детская линейка', 'life'],
  ])
    assert.equal(a.guessKind(text, project), kind, text);
  assert.deepEqual([a.kindOf({ k: 'send' }), a.kindOf({}), a.kindOf({ k: 'meet' })], ['work', 'work', 'meet']);
  assert.equal(a.parse('Стоматолог завтра в 14:00').k, 'life');
  assert.deepEqual([a.parse('Сдать ролик 15 января').k, a.parse('Сдать ролик 15 января').due], ['work', '2027-01-15']);
  // форма: срок прежней «Сдачи» — её день; не трогали поля — запись не меняется
  const submit = { preventDefault() {} };
  a.openTask('old');
  assert.deepEqual([a.$('#fk').value, a.$('#fdue').value], ['work', '2027-01-13']);
  a.$('#fm').events.submit(submit);
  assert.deepEqual([a.activeItems.old.k, a.activeItems.old.due || ''], ['send', '']);
  // перенесли день — срок едет следом, стёрли срок — это обычный монтаж
  a.openTask('old');
  a.$('#fd').value = '2027-01-14';
  a.$('#fd').events.change();
  a.$('#fm').events.submit(submit);
  assert.deepEqual([a.activeItems.old.k, a.activeItems.old.due], ['work', '2027-01-14']);
  a.openTask('old');
  a.$('#fdue').value = '';
  a.$('#fm').events.submit(submit);
  assert.equal(a.activeItems.old.due, '');
  // новая задача: тип меняется вместе со словами, пока его не выбрали руками
  a.openTask(null);
  a.$('#ft').value = 'Созвон';
  a.$('#ft').events.input();
  assert.equal(a.$('#fk').value, 'meet');
  a.$('#fk').value = 'ops';
  a.$('#fk').events.change();
  a.$('#ft').value = 'Созвон с врачом';
  a.$('#ft').events.input();
  assert.equal(a.$('#fk').value, 'ops');
  a.close();
  // агент: тип меняется, только если о нём сказали; ответ прежней программы понятен
  const ctx = a.agentContext(),
    ref = Object.entries(ctx.tr).find(([, id]) => id === 'call')[0],
    kind = (text, k) => a.validatePlan({ ops: [{ op: 'update', ref, kind: k, day: '2027-01-12' }] }, ctx, text).acts[0].p.k;
  assert.equal(kind('созвон перенеси на вторник', 'meet'), undefined);
  assert.equal(kind('созвон на вторник, это встреча', 'meet'), 'meet');
  const made = (k) => a.validatePlan({ ops: [{ op: 'create', title: 'Ролик', kind: k, day: '2027-01-12' }] }, ctx).acts[0].p;
  const doer = (text, name) => a.validatePlan({ ops: [{ op: 'create', title: 'Дело', who: name }] }, ctx, text).acts[0].p.w || 'me';
  assert.equal(doer('завтра созвон с Мариной по ролику', 'Марина'), 'me');
  assert.equal(doer('встреча со Светой', 'Света'), 'me');
  assert.equal(doer('созвон с Петей, потом поручи Пете монтаж', 'Петя'), 'Петя');
  assert.equal(doer('монтаж делает Марина', 'Марина'), 'Марина');
  assert.equal(doer('снимает Марина', 'Марина'), 'Марина');
  assert.deepEqual([made('send').k, made('send').due, made('life').k, made('work').k], [undefined, '2027-01-12', 'life', undefined]);
});
test('Личное не входит в загрузку, но забирает рабочее время, встречи не переносятся сами', async () => {
  const data = empty();
  data.items = {
    job: { t: 'Монтаж', d: '2027-01-11', h: 5, w: 'me', k: 'work' },
    doc: { t: 'Стоматолог', d: '2027-01-11', tm: '14:00', h: 2, w: 'me', k: 'life' },
    gym: { t: 'Тренировка', d: '2027-01-11', tm: '18:30', h: 1.5, w: 'me', k: 'life' },
    old: { t: 'Подарок сыну', d: '2027-01-08', w: 'me', k: 'life' },
    some: { t: 'Прогулка', d: '', w: 'me', k: 'life' },
    trip: { t: 'Поездка', d: '2027-01-16', tm: '12:00', h: 5, w: 'me', k: 'life' },
    talk: { t: 'Встреча', d: '2027-01-08', h: 1, w: 'me', k: 'meet' },
    tail: { t: 'Титры', d: '2027-01-08', h: 1, w: 'me', k: 'work' },
    sent: { t: 'Подарок', d: '2027-01-11', w: 'Вера', k: 'life' },
  };
  const a = await app({ data });
  assert.equal(a.load('2027-01-11'), 5);
  // два часа у врача и полчаса тренировки до 19:00
  assert.deepEqual([a.cap('2027-01-11').n, a.cap('2027-01-11').m], [3.5, 7.5]);
  assert.deepEqual([a.cap('2027-01-16').n, a.cap('2027-01-16').m], [0, 8]);
  a.renderDay('2027-01-11');
  assert.match(a.$('#dl').textContent, /5 ч из 3,5, перебор 1,5 ч, хвосты 2 ч, личное 2,5 ч/);
  const html = a.$('#dlist').innerHTML,
    life = html.slice(html.indexOf('Личное</p>'), html.indexOf('Делегировано</p>'));
  assert.deepEqual(life.match(/data-id="\w+"/g), ['data-id="doc"', 'data-id="gym"', 'data-id="old"']);
  assert.match(life, /14:00 · 2 ч/);
  assert.ok(!html.slice(0, html.indexOf('Личное</p>')).includes('data-id="doc"'));
  assert.match(a.$('#track').innerHTML, /data-id="doc"/);
  a.renderProjects();
  assert.match(a.$('#personal').innerHTML, /Личное.*Подарок сыну.*Стоматолог.*Прогулка/);
  assert.ok(!a.$('#nodate').innerHTML.includes('Прогулка') && !a.$('#given').innerHTML.includes('Стоматолог'));
  assert.deepEqual(Array.from(a.arrange().acts, (x) => x.id).filter((id) => id !== 'tail' && id !== 'job'), []);
  a.openMenu('doc');
  assert.ok(!a.$('#tml').innerHTML.includes('data-ta="run"'));
});
test('Форма меняет только то, что поправили: правки с другого устройства и отсчёт сохраняются', async () => {
  const data = empty();
  data.projects = { p: { name: 'Кофейня', st: 'active' } };
  data.items = { a: { t: 'Монтаж', p: 'p', d: '2027-01-11', h: 4, w: 'me', k: 'work', n: 'старое', run: 1, ask: true } };
  const a = await app({ data }),
    submit = { preventDefault() {} };
  a.openTask('a');
  assert.equal(a.$('#fh1').value, '4');
  assert.equal(a.$('#fmore').open, true);
  // пока форма открыта, пришла правка с другого устройства
  a.putItem('a', { ...a.activeItems.a, n: 'с телефона', d: '2027-01-12' });
  a.$('#fh1').value = '2,5';
  a.$('#fm').events.submit(submit);
  const x = a.activeItems.a;
  assert.deepEqual([x.h, x.n, x.d, x.run, x.ask, x.w], [2.5, 'с телефона', '2027-01-12', 1, true, 'me']);
  // ошибка в часах не сохраняется
  a.openTask('a');
  a.$('#fh1').value = 'много';
  a.$('#fm').events.submit(submit);
  assert.match(a.$('#ferr').textContent, /число часов/);
  assert.equal(a.activeItems.a.h, 2.5);
  a.close();
  // задачу удалили на другом устройстве, пока её правили: сохранение возвращает её целиком
  a.openTask('a');
  a.deleteItem('a');
  a.$('#ft').value = 'Монтаж ролика';
  a.$('#fm').events.submit(submit);
  assert.deepEqual([a.activeItems.a.t, a.activeItems.a.p, a.activeItems.a.h], ['Монтаж ролика', 'p', 2.5]);
  // новая задача: без проекта и без лишних полей
  a.openTask(null, { t: 'Звонок' });
  a.$('#fm').events.submit(submit);
  const made = Object.values(a.activeItems).find((y) => y.t === 'Звонок');
  assert.deepEqual([made.p, made.d, made.w, made.k, made.h], ['', '2027-01-11', 'me', 'work', 0]);
  assert.ok(!('ask' in made) && !('cap' in made));
});
test('Перенос предупреждает об отпуске, сроке и перегрузе, отмена переживает слияние', async () => {
  const data = empty();
  data.meta = { vacFrom: '2027-01-20', vacTo: '2027-01-22' };
  data.items = {
    a: { t: 'Монтаж', d: '2027-01-11', h: 4, f: 1, due: '2027-01-14', w: 'me', k: 'work', u: 1 },
    b: { t: 'Цвет', d: '2027-01-13', h: 8, w: 'me', k: 'work', u: 1 },
  };
  const a = await app({ data }),
    note = (d) => a.moveNote(a.activeItems.a, d);
  assert.equal(note('2027-01-12'), 'Перенесено на 12 янв');
  assert.match(note('2027-01-13'), /там выйдет 11 ч/); // три часа осталось и восемь уже стоит
  assert.match(note('2027-01-15'), /позже срока 14 янв/);
  assert.match(note('2027-01-21'), /отпуск/);
  a.moveTask('a', '');
  assert.equal(a.activeItems.a.d, '');
  a.undo();
  assert.equal(a.activeItems.a.d, '2027-01-11');
  // закрыли и отменили: день закрытия не возвращается с другого устройства
  a.toggleDone('b');
  assert.equal(a.activeItems.b.dn, '2027-01-11');
  const uploaded = JSON.parse(a.storage['tempo-data']);
  a.undo();
  const merged = a.merge(a.database, uploaded).items.b;
  assert.deepEqual([!!merged.done, merged.dn], [false, '']);
});
test('Закрытый хвост виден в сегодняшнем списке, остаток дня считается без потраченного', async () => {
  const data = empty();
  data.items = {
    tail: { t: 'Титры', d: '2027-01-08', h: 2, w: 'me', k: 'work' },
    now: { t: 'Монтаж', d: '2027-01-11', h: 5, f: 2, w: 'me', k: 'work' },
  };
  const a = await app({ data });
  a.renderDay('2027-01-11');
  assert.equal(a.$('#dl').textContent, 'осталось 3 ч из 5, хвосты 2 ч');
  a.toggleDone('tail');
  assert.match(a.$('#dlist').innerHTML, /class="row done"[^>]*data-id="tail"/);
  assert.equal(a.$('#dl').textContent, 'осталось 3 ч из 5');
});
test('Зажатие открывает меню и гасит запоздалый клик, даже если таймер не успел', async () => {
  const data = empty();
  data.items = { a: { t: 'Монтаж', d: '2027-01-11', w: 'me', k: 'work' } };
  const a = await app({ data }),
    target = { matches: (s) => s === '[data-id]', closest: () => null, dataset: { id: 'a' }, parentElement: null },
    seen = [],
    e = (x) => ({
      pointerType: 'touch', isPrimary: true, cancelable: true, target, clientX: 100, clientY: 100, timeStamp: 0,
      preventDefault: () => seen.push('prevent'), stopPropagation: () => seen.push('stop'), ...x,
    }),
    // таймеры в тестах не идут: так же ведёт себя подвисшая страница
    press = (ms, moved = 0) => {
      seen.length = 0;
      a.$('#tml').innerHTML = '';
      a.emit('pointerdown', e());
      if (moved) a.emit('pointermove', e({ clientY: 100 + moved }));
      a.emit('pointerup', e({ timeStamp: ms, clientY: 100 + moved }));
      a.emit('touchend', e());
      const prevented = seen.includes('prevent');
      a.emit('click', e());
      return [a.$('#tml').innerHTML !== '', prevented, seen.includes('stop')];
    };
  assert.deepEqual(press(800), [true, true, true]);
  assert.deepEqual(press(120), [false, false, false]); // обычное нажатие проходит
  assert.deepEqual(press(800, 40), [false, false, false]); // палец листал список
});
test('Свайп: соседний день едет рядом, дуга большого пальца не теряется, короткое движение возвращает', async () => {
  const data = empty();
  data.meta = { vacFrom: '2027-01-12', vacTo: '2027-01-15' };
  data.items = { a: { t: 'Титры', d: '2027-01-10', h: 1, w: 'me', k: 'work' }, b: { t: 'Монтаж', d: '2027-01-11', w: 'me', k: 'work' } };
  const a = await app({ data }),
    main = a.$('main'),
    target = { matches: () => false, closest: () => null, parentElement: null };
  let t = 0;
  const e = (x, y, more) => ({ pointerType: 'touch', isPrimary: true, target, clientX: x, clientY: y, timeStamp: (t += 16), ...more }),
    // путь пальца; отвечает, отобрал ли свайп жест у прокрутки
    swipe = (...path) => {
      a.emit('pointerdown', e(...path[0]));
      path.slice(1).forEach((p) => a.emit('pointermove', e(...p)));
      let claimed = false;
      main.events.touchmove({ cancelable: true, preventDefault: () => (claimed = true) });
      return claimed;
    },
    up = (name = 'pointerup') => a.emit(name, e(0, 0));
  // вперёд, в отпуск: соседний день уже нарисован, а сам экран ещё прежний
  assert.ok(swipe([300, 400], [280, 400], [200, 400], [100, 400]));
  const next = main.parts.at(-1);
  assert.equal(next.parts[0].querySelector('#dh').textContent, 'Вторник, 12');
  assert.equal(a.$('#dh').textContent, 'Понедельник, 11');
  assert.equal(main.style.transform, 'translateX(-194px)');
  up();
  assert.match(main.style.transition, /^transform 240ms cubic-bezier\(0\.2, 0\.[789]/); // взмах подхватывает скорость пальца
  a.wait();
  assert.deepEqual([a.day, a.$('#dh').textContent, next.removed, main.style.transform], ['2027-01-12', 'Вторник, 12', true, '']);
  // назад по дуге, как ведёт большой палец
  assert.ok(swipe([80, 600], [90, 593], [160, 545], [300, 430]));
  up();
  a.wait();
  assert.equal(a.day, '2027-01-11');
  // короткое медленное движение и отобранный жест возвращают страницу на место
  swipe([100, 400], [130, 400], [150, 400]);
  t += 200;
  up();
  assert.match(main.style.transition, /^transform 400ms cubic-bezier\(0\.2, 0\.30/); // отпустили без скорости: едет мягко
  a.wait();
  swipe([100, 400], [200, 400], [350, 400]);
  up('pointercancel');
  a.wait();
  assert.deepEqual([a.day, main.style.transform], ['2027-01-11', '']);
  // прокрутку вниз не трогаем
  assert.ok(!swipe([100, 400], [104, 380], [200, 300]));
  up();
  // новое касание не ждёт, пока страница доедет
  swipe([300, 400], [100, 400]);
  up();
  swipe([300, 400], [100, 400]);
  up();
  a.wait();
  assert.equal(a.day, '2027-01-13');
  // пришла синхронизация, пока палец держит страницу: перерисуем, когда отпустит
  swipe([100, 400], [120, 400]);
  a.putItem('b', { ...a.activeItems.b, d: '2027-01-13', t: 'Новое' });
  a.render();
  assert.ok(!a.$('#dlist').innerHTML.includes('Новое'));
  t += 200;
  up();
  a.wait();
  assert.ok(a.$('#dlist').innerHTML.includes('Новое'));
});
test('Меню задачи: дни без текущего, поручение и действия по состоянию', async () => {
  const data = empty();
  data.projects = { p: { name: 'Кофейня', c: '#b9a6ee', st: 'active' } };
  data.items = {
    a: { t: 'Монтаж', p: 'p', d: '2027-01-12', w: 'me', k: 'work' },
    b: { t: 'Титры <b>', p: 'p', d: '2027-01-11', w: 'Вера', k: 'work' },
    c: { t: 'Смета', d: '2027-01-11', w: 'me', k: 'work', done: true },
  };
  const a = await app({ data }), // понедельник
    menu = (id) => (a.openMenu(id), a.$('#tml').innerHTML);
  const own = menu('a');
  assert.match(own, /data-ta="run"/);
  assert.deepEqual(own.match(/data-to="[^"]*"/g), ['data-to="2027-01-11"', 'data-to="2027-01-13"', 'data-to="2027-01-18"', 'data-to=""']);
  assert.match(own, /data-who="Вера"/);
  const given = menu('b');
  assert.ok(!given.includes('data-ta="run"') && given.includes('Сделаю сам'));
  assert.equal(a.$('#tmt').textContent, 'Титры <b> · 11 янв · делает Вера');
  const done = menu('c');
  assert.ok(done.includes('Вернуть в работу') && !done.includes('data-to='));
});
/* ---------- вкладка «Агент» */
const chatOp = (o) => ({
  op: 'update', ref: null, title: null, project: null, new_project: null, who: null, kind: 'keep', day: null, time: null,
  due: null, hours: null, fact: null, done: 'keep', note_add: null, subs_add: [], subs_done: [], ...o,
});
const chatAnswer = (o) => ({ say: 'Смотри', options: [], letters: [], quick: [], ...o });
const chatPlan = () =>
  chatAnswer({
    options: [
      { title: 'Спокойно', price: 'Среда плотнее', best: true, letters: [], ops: [chatOp({ ref: 't1', day: '2027-01-13' })] },
      {
        title: 'Дожать',
        price: 'Сгорает вечер',
        best: true,
        letters: [{ to: 'Марта', text: 'Покажу <b>завтра</b>' }],
        ops: [chatOp({ ref: 't2', day: '2027-01-13' }), chatOp({ op: 'delete', ref: 't404' })],
      },
    ],
  });
async function chatApp(reply, more = {}) {
  const sent = [],
    data = empty();
  data.projects = { p: { name: 'Кофейня', client: 'Марта', c: '#f7c873', st: 'active', o: 1, note: 'тайна проекта' } };
  data.items = {
    a: { t: 'Монтаж', p: 'p', w: 'me', k: 'work', d: '2027-01-11', h: 5, o: 1, n: 'тайна задачи' },
    b: { t: 'Цвет', p: 'p', w: 'me', k: 'work', d: '2027-01-12', h: 9, due: '2027-01-12', o: 2 },
    c: { t: 'Титры', p: 'p', w: 'me', k: 'work', d: '2027-01-13', h: 2, o: 3 },
  };
  data.debts = { d: { t: 'Должник', dir: 'in', sum: 777, cur: 'USD', paid: 0 } };
  data.meta = { about: 'Помогает Рома' };
  const a = await app({
    data,
    page: { hash: '#agent' },
    cfg: { oai: LINK },
    fetch: async (url, req) => {
      sent.push(JSON.parse(req.body));
      const v = await reply(sent.length);
      return { ok: true, status: 200, json: async () => (v.error ? v : { mode: 'chat', answer: v, model: 'claude-opus-5-6' }) };
    },
    ...more,
  });
  a.state.config.oai = LINK;
  a.render();
  const press = (dataset) => a.$('#chat').events.click({ target: { closest: () => ({ dataset }) } });
  return { a, sent, press, html: () => a.$('#chat').innerHTML };
}
test('Разговор с агентом: снимок без долгов и заметок, варианты с часами, внести и отменить', async () => {
  const { a, sent, press, html } = await chatApp((n) => (n === 1 ? chatPlan() : chatAnswer({ say: 'Ок' })));
  assert.match(html(), /Рассказывай/);
  await a.sendChat('Не успеваю <i>');
  const first = sent[0].messages[0].content;
  assert.equal(sent[0].mode, 'chat');
  for (const part of ['Помогает Рома', 'Марта', 'Монтаж', 'Не успеваю']) assert.ok(first.includes(part), part);
  assert.doesNotMatch(first, /Должник|777|тайна/);
  assert.match(html(), /Не успеваю &lt;i&gt;/);
  assert.doesNotMatch(html(), /<b>завтра/);
  assert.equal(html().split('советую').length, 2, 'советуем один вариант');
  // часы считает приложение: 2 + 5 и 2 + 9
  assert.match(html(), /2 → 7 ч/);
  assert.match(html(), /выйдет 11 ч, предел 10 ч/);
  assert.match(html(), /«Цвет» встанет на 13 янв, позже срока 12 янв/);
  assert.match(html(), /Часть правок не распознал/);
  assert.equal(a.activeItems.a.d, '2027-01-11', 'до «Внести» график прежний');
  press({ take: '0' });
  assert.equal(a.activeItems.a.d, '2027-01-13');
  assert.equal(a.activeItems.b.d, '2027-01-12');
  assert.match(html(), /внесено, правок: 1/);
  assert.doesNotMatch(html(), /Покажу/, 'письмо чужого варианта не нужно');
  press({ take: '1' });
  assert.equal(a.activeItems.b.d, '2027-01-12', 'второй вариант поверх первого не вносится');
  press({ revert: '' });
  assert.equal(a.activeItems.a.d, '2027-01-11');
  press({ take: '1' });
  assert.match(html(), /Покажу/);
  await a.sendChat('Дальше');
  const next = sent[1].messages;
  assert.deepEqual(next.slice(0, 1), sent[0].messages, 'прежние реплики не меняются');
  assert.deepEqual(next.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.match(next[2].content, /внёс в график «Дожать»[\s\S]*новый снимок/);
  await a.sendChat('И ещё');
  assert.doesNotMatch(sent[2].messages[4].content, /Календарь|внёс/, 'без изменений снимок не повторяем');
  assert.ok(JSON.parse(a.storage['tempo-chat']).log.length >= 6);
});
test('Разговор с агентом: сбой не теряет сообщение, старая программа и поздний ответ', async () => {
  let mode = 'busy';
  const wait = gate();
  const { a, sent, press, html } = await chatApp(async () => {
    if (mode === 'late') await wait.wait;
    return mode === 'busy' ? { error: 'busy' } : chatAnswer({ say: 'Ответ' });
  });
  await a.sendChat('Первое');
  assert.match(html(), /перегружена[\s\S]*Повторить/);
  mode = 'ok';
  await press({ again: '' });
  assert.deepEqual(sent[1], sent[0]);
  assert.match(html(), /Ответ/);
  mode = 'late';
  const asking = a.sendChat('Второе');
  assert.equal(a.chatBusy(), true);
  press({ clear: '' });
  wait.resolve();
  await asking;
  assert.match(html(), /Рассказывай/, 'ответ на прежний разговор не всплывает');
  assert.equal(a.chatBusy(), false);
  const old = await chatApp(async () => ({ error: 'request' }));
  await old.a.sendChat('Привет');
  assert.match(old.html(), /программу нужно обновить/);
});
test('Память агента: пишется из разговора, переживает очистку чата, лишнее стирается', async () => {
  const facts = ['По средам не работает <i>после 17:00</i>', 'помогает рома.', '  '];
  const { a, sent, press, html } = await chatApp((n) => chatAnswer(n === 1 ? { remember: facts } : {}));
  const about = () => a.state.database.meta.about;
  assert.match(html(), /Что агент помнит/, 'в настройках уже есть рассказ');
  assert.doesNotMatch(html(), /Очистить чат/, 'пустой чат чистить незачем');
  await a.sendChat('Запомни про среды');
  assert.equal(about(), 'Помогает Рома\nПо средам не работает <i>после 17:00</i>', 'известное не дублируем');
  assert.match(html(), /Запомнил:<\/b> По средам не работает &lt;i&gt;после/);
  await a.sendChat('Дальше');
  assert.doesNotMatch(sent[1].messages[2].content, /Календарь/, 'ради памяти график заново не шлём');
  press({ clear: '' });
  assert.match(html(), /Рассказывай[\s\S]*Что агент помнит/);
  assert.deepEqual(JSON.parse(a.storage['tempo-chat']).turns, []);
  assert.match(about(), /По средам/, 'память осталась');
  await a.sendChat('Привет');
  assert.equal(sent[2].messages.length, 1);
  assert.match(sent[2].messages[0].content, /По средам не работает/, 'новый чат знает то же самое');
  assert.doesNotMatch(sent[2].messages[0].content, /Запомни про среды/);
});
test('Память агента: забыть, вернуть чат и не мешать отмене правок', async () => {
  const { a, sent, press, html } = await chatApp((n) => (n === 1 ? chatPlan() : chatAnswer(n === 2 ? { remember: ['Монтирует по утрам'] } : {})));
  await a.sendChat('Не успеваю');
  press({ take: '0' });
  await a.sendChat('Утром мне легче');
  assert.match(html(), /data-revert/, 'память не отнимает отмену внесённого');
  press({ forget: '3.0' });
  assert.equal(a.state.database.meta.about, 'Помогает Рома');
  assert.doesNotMatch(html(), /Запомнил/);
  await a.sendChat('Дальше');
  assert.match(sent[2].messages.at(-1).content, /больше это не записывай: «Монтирует по утрам»/);
  const before = html();
  press({ clear: '' });
  assert.match(html(), /Рассказывай/);
  a.$('#tu').events.click();
  assert.equal(html(), before, 'очистку можно отменить');
});
test('Облачный разговор: Claude потоком, ошибки, запасная бесплатная модель', async () => {
  const worker = (await import('../cloud/worker.js')).default,
    KEY = 'k'.repeat(48),
    CLAUDE = 'sk-ant-' + 'x'.repeat(30),
    real = globalThis.fetch,
    good = chatAnswer({ say: 'Да' });
  const messages = [{ role: 'user', content: 'Привет' }];
  const stream = (text, end = 'end_turn') => {
    const raw = [
      { type: 'message_start', message: { model: 'claude-opus-5-6', usage: { input_tokens: 5 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(0, 9) } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(9) } },
      { type: 'message_delta', delta: { stop_reason: end }, usage: { output_tokens: 7 } },
    ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
    // кусок рвёт русскую букву пополам
    const bytes = new TextEncoder().encode(raw),
      cut = bytes.indexOf(0xd0) + 1;
    return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, cut)); c.enqueue(bytes.slice(cut)); c.close(); } }));
  };
  const fail = (status, message) => new Response(JSON.stringify({ error: { message } }), { status });
  const talk = async (claude, { body = { mode: 'chat', messages }, env = { ANTHROPIC_API_KEY: CLAUDE }, ai } = {}) => {
    const asked = [];
    globalThis.fetch = async (url, req) => (asked.push([url, req, JSON.parse(req.body)]), claude(asked.length));
    try {
      const r = await worker.fetch(
        new Request('https://a.workers.dev/', { method: 'POST', headers: { Authorization: 'Bearer ' + KEY }, body: JSON.stringify(body) }),
        { AGENT_KEY: KEY, AI: { run: ai || (() => assert.fail('бесплатная модель не нужна')) }, ...env },
      );
      return { status: r.status, asked, body: await r.json() };
    } finally {
      globalThis.fetch = real;
    }
  };
  const ok = await talk(() => stream(JSON.stringify(good)));
  assert.deepEqual(ok.body.answer, good);
  assert.equal(ok.body.model, 'claude-opus-5-6');
  const [url, req, sent] = ok.asked[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(req.headers['x-api-key'], CLAUDE);
  assert.deepEqual(sent.messages, messages);
  assert.equal(sent.output_config.format.type, 'json_schema');
  for (const k of ['temperature', 'thinking', 'tool_choice']) assert.ok(!(k in sent), k);
  assert.ok(!JSON.stringify(ok.body).includes(CLAUDE));
  const code = async (r) => (await talk(r)).body.error;
  assert.equal(await code(() => fail(401, 'invalid x-api-key')), 'claude');
  assert.equal(await code(() => fail(400, 'Your credit balance is too low')), 'credit');
  assert.equal(await code(() => fail(529, 'Overloaded')), 'busy');
  assert.equal(await code(() => stream('{"say', 'max_tokens')), 'long');
  assert.equal(await code(() => stream('', 'refusal')), 'refusal');
  const again = await talk((n) => (n === 1 ? stream('', 'schema_enforcement_failed') : stream(JSON.stringify(good))));
  assert.equal(again.asked.length, 2);
  assert.deepEqual(again.body.answer, good);
  const plain = await talk((n) => (n === 1 ? fail(400, 'Schema is too complex for compilation.') : stream(JSON.stringify(good))));
  assert.ok(!plain.asked[1][2].output_config.format);
  assert.deepEqual(plain.body.answer, good);
  // без ключа — бесплатная модель, в Anthropic ничего не уходит
  for (const env of [{}, { ANTHROPIC_API_KEY: 'off' }]) {
    const free = await talk(() => assert.fail('Claude не подключён'), {
      env,
      ai: async () => ({ choices: [{ message: { content: JSON.stringify(good) } }] }),
    });
    assert.deepEqual(free.body.answer, good);
    assert.equal(free.body.model, 'gpt-oss-120b');
  }
  // раздумья съели ответ: второй заход короче
  const efforts = [];
  const short = await talk(() => assert.fail(), {
    env: {},
    ai: async (m, o) => {
      efforts.push(o.reasoning_effort);
      return { choices: [efforts.length === 1 ? { finish_reason: 'length', message: {} } : { message: { content: JSON.stringify(good) } }] };
    },
  });
  assert.deepEqual([short.body.answer, efforts], [good, ['medium', 'low']]);
  for (const bad of [undefined, [], [{ role: 'assistant', content: 'x' }], [...messages, ...messages, ...messages], [{ role: 'user', content: '' }]])
    assert.equal((await talk(() => assert.fail(), { body: { mode: 'chat', messages: bad } })).status, 400);
});
test('Облачный разговор: Gemini, очередь моделей и запасная от Cloudflare', async () => {
  const worker = (await import('../cloud/worker.js')).default,
    KEY = 'k'.repeat(48),
    GOOGLE = 'AQ.' + 'g'.repeat(40),
    real = globalThis.fetch,
    good = chatAnswer({ say: 'Да' }),
    messages = ['Привет', 'Слушаю', 'Перенеси смету'].map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }));
  const reply = (parts, finishReason = 'STOP') =>
    new Response([...parts.map((p) => ({ candidates: [{ content: { parts: [p] } }] })), { candidates: [{ finishReason }], usageMetadata: { totalTokenCount: 9 } }].map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join(''));
  const yes = () => { const t = JSON.stringify(good); return reply([{ text: 'мысли', thought: true }, { text: t.slice(0, 9) }, { text: t.slice(9) }]); };
  const fail = (status, more) => new Response(JSON.stringify({ error: { message: '', ...more } }), { status });
  const daily = () => fail(429, { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] });
  const talk = async (google, env = {}) => {
    const asked = [];
    let spare = 0;
    globalThis.fetch = async (url, req) => (asked.push([/models\/([^:]+)/.exec(url)?.[1], url, req, JSON.parse(req.body)]), google(asked.length));
    try {
      const r = await worker.fetch(
        new Request('https://a.workers.dev/', { method: 'POST', headers: { Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ mode: 'chat', messages }) }),
        { AGENT_KEY: KEY, GEMINI_API_KEY: GOOGLE, AI: { run: async () => (spare++, { choices: [{ message: { content: JSON.stringify(good) } }] }) }, ...env },
      );
      const body = await r.json();
      return { asked, spare, names: asked.map((x) => x[0]), body };
    } finally {
      globalThis.fetch = real;
    }
  };
  const ok = await talk(yes);
  assert.deepEqual([ok.body.answer, ok.body.model, ok.body.instead, ok.spare], [good, 'gemini-helium', undefined, 0]);
  const [, url, req, sent] = ok.asked[0];
  assert.equal(req.headers['x-goog-api-key'], GOOGLE);
  assert.ok(!url.includes(GOOGLE) && !JSON.stringify(ok.body).includes(GOOGLE));
  assert.deepEqual(sent.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.equal(sent.generationConfig.responseFormat.text.schema.type, 'object');
  // лимит у каждой модели свой
  const next = await talk((n) => (n === 1 ? daily() : yes()));
  assert.deepEqual([next.body.model, next.body.instead], ['gemini-4-hydrogen', { model: 'gemini-helium', why: 'limit' }]);
  const none = await talk((n) => (n === 1 ? fail(503) : n === 2 ? reply([{ text: '{"say' }], 'MAX_TOKENS') : daily()));
  assert.deepEqual([none.names, none.body.model, none.body.instead.why], [['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash'], 'gpt-oss-120b', 'busy']);
  // негодный ключ и чужая страна: остальных не дёргаем
  for (const [bad, why] of [
    [() => fail(400, { details: [{ reason: 'API_KEY_INVALID' }] }), 'key'],
    [() => fail(400, { message: 'User location is not supported for the API use.' }), 'place'],
  ]) {
    const r = await talk(bad);
    assert.deepEqual([r.asked.length, r.body.model, r.body.instead.why], [1, 'gpt-oss-120b', why]);
  }
  // первая думала сто секунд: вторая отвечает короче, а не сдаёмся сразу
  const clock = Date.now;
  let late = 0;
  Date.now = () => clock() + late;
  try {
    const slow = await talk((n) => (n === 1 ? ((late = 100000), Promise.reject(new DOMException('', 'TimeoutError'))) : yes()));
    assert.deepEqual([slow.body.model, slow.body.instead.why, slow.asked.map((x) => x[3].generationConfig.thinkingConfig.thinkingLevel)], ['gemini-4-hydrogen', 'busy', ['medium', 'low']]);
  } finally {
    Date.now = clock;
  }
  // не ответил никто: называем то, что пройдёт быстрее
  const spent = { AI: { run: async () => { throw Error('3036: daily free allocation') } } },
    why = async (r) => (await talk(r, spent)).body.error;
  assert.deepEqual([await why(daily), await why(() => fail(503)), await why(() => fail(401))], ['limit', 'busy', 'gemini']);
  // схема не подошла: та же модель, форма словами
  const plain = await talk((n) => (n === 1 ? fail(400, { message: 'schema is too complex' }) : yes()));
  assert.deepEqual([plain.names, plain.body.instead], [['gemini-helium', 'gemini-helium'], undefined]);
  assert.ok(!plain.asked[1][3].generationConfig.responseFormat);
  const off = await talk(() => assert.fail('ключа нет'), { GEMINI_API_KEY: 'off' });
  assert.equal(off.body.model, 'gpt-oss-120b');
  const kind = async (env) =>
    (await (await worker.fetch(new Request('https://a.workers.dev/', { headers: { Authorization: 'Bearer ' + KEY } }), { AGENT_KEY: KEY, ...env })).json()).chat;
  assert.deepEqual([await kind({ GEMINI_API_KEY: GOOGLE }), await kind({ GEMINI_API_KEY: 'off' })], ['gemini', 'free']);
});
test('Разговор с агентом: под ответом видно, какая модель отвечала', async () => {
  const from = [
    { model: 'gemini-helium' },
    { model: 'gemini-3.8-flash', instead: { model: 'gemini-helium', why: 'limit' } },
    { model: 'gpt-oss-120b', instead: { model: 'gemini-helium', why: '<b>' } },
  ];
  let n = 0;
  const { a, html } = await chatApp(() => {}, {
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ mode: 'chat', answer: chatAnswer({ say: 'Ок' }), ...from[n++] }) }),
  });
  for (const t of ['раз', 'два', 'три']) await a.sendChat(t);
  assert.deepEqual([...html().matchAll(/class="by">([^<]*)</g)].map((m) => m[1]), [
    'Gemini Helium',
    'Gemini 3.8 Flash. Gemini Helium: на сегодня кончился лимит',
    'GPT-OSS (Cloudflare). Gemini Helium: не справилась с ответом',
  ]);
});
test('Схема разговора подходит Claude: у каждого объекта закрытый список обязательных полей', async () => {
  const { CHATSCH, CHAT } = await import('../js/assistant/prompt.js');
  (function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.type === 'object') {
      assert.equal(v.additionalProperties, false);
      // у правки обязательно только действие: лишние поля раздували ответ до обрыва
      assert.deepEqual([...v.required].sort(), v.properties.op ? { create: ['day', 'hours', 'op', 'title'] }[v.properties.op.enum[0]] || ['op', 'ref'] : Object.keys(v.properties).sort());
    }
    assert.ok(!('nullable' in v) && !('oneOf' in v) && !('maxItems' in v));
    Object.values(v).forEach(walk);
  })(CHATSCH);
  assert.doesNotMatch(CHAT, /undefined|\$\{/);
});
test('Разговор с агентом: новый проект с выдуманным номером и служебные номера в тексте', async () => {
  const { a, press, html } = await chatApp(() =>
    chatAnswer({
      say: 'Начни с монтажа (t1).',
      options: [
        {
          title: 'Берём', price: '', best: true, letters: [],
          ops: [
            chatOp({ op: 'create', title: 'Ролик', project: 'p9', new_project: 'Пекарня', day: '2027-01-14', hours: 3 }),
            chatOp({ op: 'create', title: 'Чужое', project: 'p9', day: '2027-01-14' }),
            chatOp({ ref: 't1', project: '', day: '2027-01-14' }),
          ],
        },
      ],
    }),
  );
  await a.sendChat('Новый заказ');
  assert.match(html(), /Начни с монтажа\./);
  assert.match(html(), /Часть правок не распознал/);
  press({ take: '0' });
  const made = Object.values(a.activeItems).find((x) => x.t === 'Ролик');
  assert.equal(a.projectsById[made.p].name, 'Пекарня');
  assert.equal(a.activeItems.a.p, 'p');
  assert.ok(!Object.values(a.activeItems).some((x) => x.t === 'Чужое'));
});
test('Раскладка после модели: дни не выходят за предел, сроки целы, просьбу про одну задачу не трогаем', async () => {
  const data = empty();
  const put = (k, d, h, o = {}) => (data.items[k] = { t: k, w: 'me', k: 'work', d, h, o: 1, ...o });
  put('meet', '2027-01-13', 3, { k: 'meet', tm: '12:00' });
  put('a', '2027-01-11', 6, { due: '2027-01-15' });
  put('b', '2027-01-11', 6, { due: '2027-01-13', tm: '10:00' });
  put('c', '2027-01-11', 5, { due: '2027-01-15' });
  put('d', '2027-01-08', 4, { due: '2027-01-15' });
  put('late', '2027-01-08', 30, { due: '2027-01-15' });
  const a = await app({ data });
  const to = (id, d, p = {}) => ({ op: 'update', id, p: { d, ...p }, np: null, note: null, sa: [], sd: [], on: true });
  const wish = [to('a', '2027-01-13'), to('b', '2027-01-13'), to('c', '2027-01-13'), to('d', '2027-01-13'), to('d', '2027-01-13', { w: 'Рома' }), to('a', '2027-01-15')];
  const { acts, moved } = a.fit(wish.slice(0, 5));
  const at = Object.fromEntries(acts.map((x) => [x.id, x.p.d ?? data.items[x.id].d]));
  assert.ok(moved > 0);
  assert.equal(acts.filter((x) => x.id === 'd').length, 1, 'две правки одной задачи слиты');
  assert.equal(acts.find((x) => x.id === 'd').p.w, 'Рома');
  for (const w of a.forecast(acts).days) assert.ok(w.now <= w.cap.m, w.d + ' ' + w.now);
  assert.ok((at.b ?? data.items.b.d) <= '2027-01-13');
  assert.ok(Object.values(at).every((d) => d <= '2027-01-13'), 'не дальше последнего дня варианта');
  assert.equal(wish[0].p.d, '2027-01-13', 'ответ модели не портим');
  // названный пользователем день остаётся, даже если он переполнен
  const one = a.fit([to('late', '2027-01-13')]);
  assert.deepEqual([one.moved, one.acts[0].p.d], [0, '2027-01-13']);
  // то, что не влезает никуда, остаётся на месте и видно в предупреждении
  const huge = a.fit([...wish.slice(0, 4), to('late', '2027-01-12')]);
  assert.match(a.forecast(huge.acts).warnings.join(), /предел 10 ч/);
});
