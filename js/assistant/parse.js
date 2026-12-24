import { parseDay, today, iso, add, pad } from '../core/common.js';
import { view, day } from '../ui/navigation.js';
import { projectsById } from '../data/store.js';
import { personIn } from '../core/people.js';

/* быстрая запись: фраза → разбор → форма */
const WDN = [
  ['воскресен', 0],
  ['понедельн', 1],
  ['вторник', 2],
  ['сред', 3],
  ['четверг', 4],
  ['пятниц', 5],
  ['суббот', 6],
];
const MRU = [
  'январ',
  'феврал',
  'март',
  'апрел',
  'ма',
  'июн',
  'июл',
  'август',
  'сентябр',
  'октябр',
  'ноябр',
  'декабр',
];
function parse(text) {
  const s = text.toLowerCase().replace(/ё/g, 'е'),
    now = parseDay(today),
    o = { t: text.trim(), w: 'me', k: 'work', d: view === 'day' ? day : '', h: 0, n: '' };
  if (/послезавтра/.test(s)) o.d = iso(add(now, 2));
  else if (/завтра/.test(s)) o.d = iso(add(now, 1));
  else if (/сегодня/.test(s)) o.d = today;
  for (const [w, n] of WDN)
    if (new RegExp('(^|\\s)(в|во|на)?\\s*' + w).test(s)) {
      let k = (n - now.getDay() + 7) % 7;
      if (k === 0) k = 7;
      o.d = iso(add(now, k));
      break;
    }
  // Сначала исключаем длительность из поиска дат. В JavaScript граница \b не учитывает кириллицу.
  const duration = /(^|[^\d.,:/])(\d+(?:[.,]\d+)?)\s*ч(?:ас(?:а|ов)?)?(?![а-яa-z0-9])/g;
  const dates = s.replace(duration, (_, prefix, value) => {
    if (!o.h) o.h = Number(value.replace(',', '.'));
    return prefix + ' ';
  });
  const date = (day, month, year) => {
    const y = year ? (year.length === 2 ? 2000 + Number(year) : Number(year)) : now.getFullYear();
    let dt = new Date(y, month - 1, day);
    if (!year && dt < now) dt = new Date(y + 1, month - 1, day);
    if (dt.getDate() === day && dt.getMonth() === month - 1) o.d = iso(dt);
  };
  const m = dates.match(/(?:^|[^\d./])(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?(?!\d)/);
  if (m) date(+m[1], +m[2], m[3]);
  else
    for (const z of dates.matchAll(/(\d{1,2})\s+([а-я]+)/g)) {
      const mi = MRU.findIndex((x, i) => (i === 4 ? /^ма[яй]/.test(z[2]) : z[2].startsWith(x)));
      if (mi >= 0) {
        date(+z[1], mi + 1);
        break;
      }
    }
  if (/срок|дедлайн|до\s+\d/.test(s) && o.d) {
    o.due = o.d;
  }
  {
    const tt = s.match(/(\d{1,2}):(\d{2})/);
    if (tt && +tt[1] < 24 && +tt[2] < 60) o.tm = pad(+tt[1]) + ':' + tt[2];
  }
  if (/полтора\s+час/.test(s)) o.h = 1.5;
  else if (/полчаса/.test(s)) o.h = 0.5;
  else if (!o.h && /(^|\s)час(\s|$|,)/.test(s)) o.h = 1;
  if (/съемк|снимаем|снимать/.test(s)) o.k = 'shoot';
  else if (/сдать|отдать|отправить|сдача/.test(s)) o.k = 'send';
  else if (/смет|созвон|позвонить|бронь|забронир|написать|сообщени|счет/.test(s)) o.k = 'ops';
  o.w = personIn(text) || 'me';
  const project = text.match(/нов(ый|ого)\s+проект[а]?\s*[:\-—]?\s*([^,.;]+)/i);
  if (project) o.newProject = project[2].trim();
  else {
    let best = '',
      bs = 0;
    const weekStart = (t) =>
      (t || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .match(/[a-zа-я0-9]{4,}/g) || [];
    const hit = (w) => s.includes(w.slice(0, Math.max(4, w.length - 2)));
    for (const [id, p] of Object.entries(projectsById)) {
      if (p.st === 'arch') continue;
      const sc = weekStart(p.name).filter(hit).length * 2 + weekStart(p.client).filter(hit).length;
      if (sc > bs) {
        bs = sc;
        best = id;
      }
    }
    if (best) o.p = best;
  }
  return o;
}

export { parse };
