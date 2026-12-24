import { palette, vivid, num, iso } from '../core/common.js';
import { stopTimer } from '../core/timer.js';
import { who } from '../core/people.js';

let projectsById = {},
  activeItems = {},
  debtsById = {},
  planMeta = {};
/* хранилище: localStorage + GitHub */
/* мост к iPhone-приложению: есть только внутри него, на сайте NB = null */
const nativeBridge = window.webkit?.messageHandlers?.tempo || null,
  notifyNative = (o) => {
    if (nativeBridge) nativeBridge.postMessage(o);
  };
const storage = {
  get: (k) => {
    if (nativeBridge && k === 'tempo-cfg') return window.__tempoCfg || null;
    try {
      return JSON.parse(localStorage.getItem(k));
    } catch (e) {
      return null;
    }
  },
  set: (k, v) => {
    if (nativeBridge && k === 'tempo-cfg') {
      notifyNative({ t: 'cfg', v });
      return;
    }
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {}
  },
};
let config = {
  owner: 'chernyakov-n',
  repo: 'tempo-data',
  path: 'data.json',
  token: '',
  oai: '',
  ...(storage.get('tempo-cfg') || {}),
};
let database = storage.get('tempo-data') || { v: 1, meta: {}, projects: {}, items: {} };
let dirty = storage.get('tempo-dirty') || 0;
const closed = (p) => p?.st === 'done' || p?.st === 'arch';
function rebuild() {
  projectsById = {};
  activeItems = {};
  debtsById = {};
  for (const [k, x] of Object.entries(database.debts || {})) if (!x.del) debtsById[k] = x;
  for (const [k, x] of Object.entries(database.projects || {})) if (!x.del) projectsById[k] = x;
  for (const [k, x] of Object.entries(database.items || {}))
    if (!x.del && (x.done || !closed(projectsById[x.p]))) activeItems[k] = x;
  planMeta = { horizon: 7, vacFrom: '', vacTo: '', ...database.meta };
}
let saved = () => {};
function onPersist(fn) {
  saved = fn;
}
function persist(ch) {
  if (ch) {
    dirty++;
    storage.set('tempo-dirty', dirty);
  }
  storage.set('tempo-data', database);
  saved(ch);
}
function configure(next) {
  config = next;
  storage.set('tempo-cfg', config);
}
function replaceData(next) {
  database = next;
  rebuild();
}
function acceptRemote(next) {
  replaceData(next);
  dirty = 0;
  storage.set('tempo-dirty', 0);
}

function putItem(id, data) {
  let x = { ...data, u: Date.now() };
  delete x.del;
  const was = database.items[id];
  // часы идущего дела поправили руками: дальше считаем от них
  if (x.run && was?.run === x.run && num(was.f) !== num(x.f)) x.run = Date.now();
  // дело закрыли или отдали: отсчёт остановлен, время записано
  if (x.run && (x.done || who(x))) x = stopTimer(x);
  // день, когда закрыли: по нему сделанное сегодня видно в сегодняшнем списке
  if (x.done && !was?.done) x.dn ||= iso(new Date());
  else if (!x.done && x.dn) x.dn = '';
  database.items[id] = x;
  activeItems[id] = x;
  persist(true);
}
/* вернуть задачу к прежнему виду. Поля, которых раньше не было, пишем пустыми: при слиянии
   с другим устройством просто пропавшее поле вернулось бы обратно */
function revertItem(id, before) {
  const blank = {};
  for (const [k, v] of Object.entries(activeItems[id] || {}))
    if (!(k in before)) blank[k] = Array.isArray(v) ? [] : typeof v === 'boolean' ? false : '';
  putItem(id, { ...blank, ...before });
}
function putProject(id, data) {
  const x = { ...data, u: Date.now() };
  delete x.del;
  database.projects[id] = x;
  projectsById[id] = x;
  persist(true);
}
function deleteItem(id) {
  database.items[id] = { del: true, u: Date.now() };
  delete activeItems[id];
  persist(true);
}
const nextOrder = () => Math.max(0, ...Object.values(activeItems).map((x) => x.o || 0)) + 1;
function newProject(name) {
  let id = 'p' + Date.now().toString(36);
  while (database.projects[id]) id += 'a';
  const used = Object.values(projectsById).map((p) => vivid(p.c));
  const c =
    palette.find((x) => !used.includes(x)) || palette[Object.keys(projectsById).length % palette.length];
  const p = {
    name,
    client: '',
    money: 'unpaid',
    c,
    st: 'active',
    o: Math.max(0, ...Object.values(projectsById).map((p) => p.o || 0)) + 1,
  };
  projectsById[id] = p;
  putProject(id, p);
  return id;
}
function putDebt(id, data) {
  const x = { ...data, u: Date.now() };
  delete x.del;
  (database.debts = database.debts || {})[id] = x;
  debtsById[id] = x;
  persist(true);
}
function deleteDebt(id) {
  database.debts[id] = { del: true, u: Date.now() };
  delete debtsById[id];
  persist(true);
}

export {
  nativeBridge,
  database,
  closed,
  notifyNative,
  storage,
  onPersist,
  config,
  dirty,
  persist,
  acceptRemote,
  planMeta,
  activeItems,
  projectsById,
  debtsById,
  putProject,
  rebuild,
  putItem,
  revertItem,
  newProject,
  nextOrder,
  deleteItem,
  putDebt,
  deleteDebt,
  replaceData,
  configure,
};
