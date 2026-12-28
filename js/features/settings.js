import { $, iso, add, parseDay } from '../core/common.js';
import {
  config,
  planMeta,
  dirty,
  notifyNative,
  database,
  configure,
  rebuild,
  persist,
  storage,
} from '../data/store.js';
import { horizon } from '../core/schedule.js';
import { show, close } from '../ui/dialogs.js';
import { busy, stopAuto, sync } from '../data/sync.js';
import { gh, b64d } from '../data/github.js';
import { AG, withoutApi, validKey } from '../assistant/groq.js';
import { cloudLink, checkCloud } from '../assistant/cloud.js';
import { micUI } from '../assistant/voice.js';
import { render } from '../ui/navigation.js';

/* настройки */
let originalPlan;
export function keyUI() {
  $('#sw').disabled = $('#noApi').checked;
}
$('#noApi').addEventListener('change', keyUI);
function openSettings() {
  $('#noApi').checked = withoutApi();
  keyUI();
  $('#sk').value = config.token;
  $('#so').value = config.owner;
  $('#sr').value = config.repo;
  $('#sw').value = config.oai;
  $('#svfrom').value = planMeta.vacFrom || '';
  $('#svto').value = planMeta.vacTo || '';
  $('#shorizon').value = String(horizon());
  $('#sabout').value = planMeta.about || '';
  originalPlan = planSettings();
  $('#sst').textContent = '';
  show('#sov');
}
function planSettings() {
  return {
    vacFrom: $('#svfrom').value,
    vacTo: $('#svto').value,
    horizon: Number($('#shorizon').value),
    about: $('#sabout').value.trim(),
  };
}
$('#svclear').addEventListener('click', () => {
  $('#svfrom').value = $('#svto').value = '';
});
$('#gear').addEventListener('click', openSettings);
$('#sc').addEventListener('click', () => $('#sov').classList.remove('on'));
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) {
    close();
    $('#sov').classList.remove('on');
  }
});
$('#slo').addEventListener('click', async () => {
  const b = $('#slo');
  if (busy) {
    $('#sst').textContent = 'Дождись завершения синхронизации.';
    return;
  }
  if (!b.classList.contains('sure')) {
    b.classList.add('sure');
    b.textContent = dirty
      ? `Не отправлено изменений: ${dirty}. Всё равно выйти?`
      : 'Точно выйти? Токен и задачи сотрутся с этого устройства';
    return;
  }
  stopAuto();
  for (const k of ['tempo-cfg', 'tempo-data', 'tempo-dirty', 'tempo-last', 'tempo-no-api', 'tempo-chat'])
    localStorage.removeItem(k);
  notifyNative({ t: 'logout' });
  try {
    for (const k of await caches.keys()) if (/^tempo-v\d+$/.test(k)) await caches.delete(k);
  } catch (e) {}
  location.replace(location.pathname);
});
$('#gear').addEventListener('click', () => {
  const b = $('#slo');
  b.classList.remove('sure');
  b.textContent = 'Выйти с этого устройства';
  b.hidden = !config.token && !Object.keys(database.items || {}).length;
});
$('#sov').addEventListener('click', (e) => {
  if (e.target === $('#sov')) $('#sov').classList.remove('on');
});
const readS = () => ({
  ...config,
  token: $('#sk').value.trim(),
  owner: $('#so').value.trim() || 'chernyakov-n',
  repo: $('#sr').value.trim() || 'tempo-data',
  oai: $('#sw').value.trim(),
});
$('#stest').addEventListener('click', async () => {
  const candidate = readS(),
    local = $('#noApi').checked;
  $('#sst').textContent = 'Проверяю…';
  if (!candidate.token) $('#sst').textContent = 'GitHub не подключён.';
  else
    try {
      const r = await gh(candidate, 'GET');
      const d = JSON.parse(b64d(r.content));
      $('#sst').textContent =
        `GitHub на связи: ${Object.values(d.items || {}).filter((x) => !x.del).length} задач, ${Object.values(d.projects || {}).filter((x) => !x.del).length} проектов.`;
    } catch (e) {
      $('#sst').textContent = 'GitHub: ' + e.message + '.';
    }
  if (local) {
    $('#sst').textContent += ' Включён режим без API. Агент и Groq отключены.';
    return;
  }
  if (!validKey(candidate.oai)) {
    $('#sst').textContent +=
      ' Нет действительного формата ключа. Включи режим без API или вставь ссылку агента либо ключ целиком.';
    return;
  }
  const cloud = cloudLink(candidate.oai);
  if (cloud) {
    try {
      const { chat } = await checkCloud(cloud);
      $('#sst').textContent +=
        ' Облако на связи, агент готов.' +
        ({ claude: ' Разговор ведёт Claude.', gemini: ' Разговор ведёт Gemini.', free: ' Разговор ведёт бесплатная модель Cloudflare.' }[chat] ||
          ' Вкладке «Агент» нужно обновить программу.');
    } catch (e) {
      $('#sst').textContent += ' Облако: ' + e.message + '.';
    }
    return;
  }
  if (candidate.oai.startsWith('sk-')) {
    $('#sst').textContent +=
      ' Ключ OpenAI используется только для голоса. Проверку расшифровки не запускали.';
    return;
  }
  if (candidate.oai.startsWith('gsk_')) {
    let t;
    try {
      const r = await fetch(AG.url + 'models', { headers: { Authorization: 'Bearer ' + candidate.oai } });
      t = r.ok
        ? ((await r.json()).data || []).some((m) => m.id === AG.model)
          ? 'Groq на связи, агент готов.'
          : 'Ключ Groq подходит, но нужной модели нет.'
        : r.status === 401
          ? 'Ключ Groq не подходит.'
          : 'Groq ответил ' + r.status + '.';
    } catch (e) {
      t = 'Нет связи с Groq.';
    }
    $('#sst').textContent += ' ' + t;
  }
});
$('#sfm').addEventListener('submit', (e) => {
  e.preventDefault();
  const plan = planSettings(),
    next = readS(),
    status = $('#sst');
  if (!$('#noApi').checked && !validKey(next.oai)) {
    status.textContent = 'Вставь ссылку агента целиком, ключ gsk_… или sk-… либо включи режим без API.';
    return;
  }
  if (busy) {
    status.textContent = 'Дождись завершения синхронизации и нажми «Сохранить» ещё раз.';
    return;
  }
  if (!!plan.vacFrom !== !!plan.vacTo || plan.vacFrom > plan.vacTo) {
    status.textContent = 'Укажи обе даты отпуска по порядку или убери обе.';
    return;
  }
  const moved = next.owner !== config.owner || next.repo !== config.repo;
  if (
    moved &&
    next.token &&
    (dirty ||
      Object.keys(database.items).length ||
      Object.keys(database.projects).length ||
      Object.keys(database.debts || {}).length) &&
    !confirm(
      'Подключить ' +
        next.owner +
        '/' +
        next.repo +
        '? При синхронизации туда могут попасть текущие задачи, проекты и долги.',
    )
  )
    return;
  storage.set('tempo-no-api', $('#noApi').checked);
  configure(next);
  const changes = {};
  if (plan.horizon !== originalPlan.horizon) changes.horizon = plan.horizon;
  if (plan.about !== originalPlan.about) changes.about = plan.about;
  if (plan.vacFrom !== originalPlan.vacFrom || plan.vacTo !== originalPlan.vacTo) {
    Object.assign(changes, {
      vacFrom: plan.vacFrom,
      vacTo: plan.vacTo,
      lastDay: plan.vacFrom ? iso(add(parseDay(plan.vacFrom), -1)) : '',
    });
  }
  if (Object.keys(changes).length) {
    database.meta = { ...database.meta, ...changes, u: Date.now() };
    rebuild();
    persist(true);
  }
  $('#sov').classList.remove('on');
  micUI();
  render();
  if (config.token) sync();
});
$('#sy').addEventListener('click', () => (config.token ? sync() : openSettings()));

export { openSettings };
