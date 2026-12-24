import { storage, onPersist, config, dirty, database, persist, acceptRemote } from './store.js';
import { scheduleNotifications } from './notifications.js';
import { $ } from '../core/common.js';
import { gh, b64d, merge, b64e } from './github.js';
import { sweep } from '../core/projects.js';
import { render } from '../ui/navigation.js';
import { toast } from '../ui/dialogs.js';

let autoT,
  busy = false,
  lastSync = storage.get('tempo-last') || 0;
function stopAuto() {
  clearTimeout(autoT);
}
onPersist((ch) => {
  scheduleNotifications();
  if (ch) {
    stopAuto();
    if (config.token) autoT = setTimeout(() => sync(true), 4000);
  }
  syncUI();
});
function syncUI(e) {
  const b = $('#sy');
  b.className = 'sync' + (busy ? ' busy' : e ? ' err' : dirty ? ' dirty' : '');
  $('#syt').textContent = busy
    ? 'Синхронизирую…'
    : e
      ? 'Ошибка синхронизации'
      : dirty
        ? `Отправить изменения: ${dirty}`
        : lastSync
          ? 'Синхронизировано ' +
            new Date(lastSync).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })
          : 'Синхронизировать';
}
async function sync(quiet) {
  if (busy) return;
  if (!config.token) return;
  const target = { ...config };
  busy = true;
  clearTimeout(autoT);
  syncUI();
  try {
    let conflicts = 0;
    for (;;) {
      let r = null,
        remote = null;
      try {
        r = await gh(target, 'GET');
        remote = JSON.parse(b64d(r.content));
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      if (remote && !remote.debts && Object.keys(database.debts || {}).length) {
        if (!dirty) persist(true);
      } /* старая вкладка могла стереть раздел «Деньги» */
      const sent = dirty;
      const next = !remote ? database : dirty ? merge(database, remote) : remote;
      if (dirty || !remote) {
        try {
          await gh(target, 'PUT', {
            message: 'Синхронизация с устройства ' + new Date().toLocaleString('ru'),
            content: b64e(JSON.stringify(next, null, 1)),
            branch: 'main',
            ...(r ? { sha: r.sha } : {}),
          });
        } catch (e) {
          if ((e.status === 409 || e.status === 422) && conflicts++ === 0) continue;
          throw e;
        }
        // Пока шла запись, могли измениться даже сами объекты в D. Перечитываем SHA
        // и объединяем актуальные данные, не заменяя их отправленным снимком.
        if (dirty !== sent) {
          conflicts = 0;
          clearTimeout(autoT);
          continue;
        }
      }
      acceptRemote(next);
      lastSync = Date.now();
      storage.set('tempo-last', lastSync);
      break;
    }
    busy = false;
    persist(false);
    sweep();
    render();
    if (!quiet) toast('Синхронизировано');
  } catch (e) {
    busy = false;
    syncUI(true);
    // без сети фоновая синхронизация молчит: на значке красная точка, попробуем ещё раз сами
    if (!quiet || !e.offline) toast('Не получилось: ' + e.message, null, 6000);
    if (dirty && e.offline) autoT = setTimeout(() => sync(true), 60000);
  }
}
window.addEventListener('online', () => {
  if (dirty) sync(true);
});

export { sync, busy, stopAuto, syncUI };
