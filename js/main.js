import { $, today, iso } from './core/common.js';
import { view, day, render } from './ui/navigation.js';
import { openDebt } from './features/money.js';
import { openIncome } from './features/income.js';
import { openTask } from './features/tasks.js';
import { sync, syncUI } from './data/sync.js';
import { rebuild, config, activeItems } from './data/store.js';
import { micUI } from './assistant/voice.js';
import { chatBusy } from './assistant/chat.js';
import { scheduleNotifications } from './data/notifications.js';
import './features/taskmenu.js';
import './features/projects.js';
import './data/backup.js';
import './features/settings.js';

$('#add').addEventListener('click', () =>
  view === 'money'
    ? openDebt(null)
    : view === 'income'
      ? openIncome()
      : openTask(null, { d: view === 'day' ? day : today }),
);
/* наступила полночь — перезагрузиться на новый день, если ничего не набирают */
const newDay = () => {
  if (
    iso(new Date()) === today ||
    document.querySelector('.ov.on') ||
    chatBusy() ||
    $('#qi').value ||
    document.activeElement?.closest('.sadd')
  )
    return false;
  location.reload();
  return true;
};
setInterval(newDay, 30000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (newDay()) return;
  sync(true);
});

/* старт */
rebuild();
render();
micUI();
syncUI();
scheduleNotifications();
if (config.token) sync(true);
else if (!Object.keys(activeItems).length) {
  $('#pct').textContent = 'Подключи GitHub';
  $('#ldt').textContent = 'Нажми шестерёнку и вставь токен.';
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#sov').classList.remove('on');
});
