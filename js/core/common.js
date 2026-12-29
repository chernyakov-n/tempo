const $ = (s) => document.querySelector(s);
/* то же внутри копии экрана: соседнюю страницу для свайпа рисует тот же код, что и сам экран */
const within = (root) => (root ? (s) => root.querySelector(s) : $);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseDay = (s) => {
  const [a, b, c] = s.split('-').map(Number);
  return new Date(a, b - 1, c);
};
const add = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const weekStart = (d) => add(d, -((d.getDay() + 6) % 7));
const shortWeekdays = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'],
  weekdays = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const shortMonths = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const months = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];
const palette = [
  '#c7b2ff',
  '#ff8f87',
  '#8fc7ff',
  '#ff9cc2',
  '#ffd84d',
  '#7fdfc8',
  '#ffb066',
  '#a2e07f',
  '#e4cfa3',
  '#a9b8ff',
  '#f0a6f0',
  '#b9c6d3',
];
/* в данных лежат прежние пастельные цвета: показываем вместо них яркие, сами данные не трогаем */
const pastel = [
  '#b9a6ee',
  '#f2a1a1',
  '#9cc9ee',
  '#f2a7cf',
  '#ecd27f',
  '#8fd6c4',
  '#f5b48a',
  '#a9cf8f',
  '#c9b8a6',
  '#9fb4f0',
  '#e6a8e0',
  '#b8c4cc',
];
const vivid = (c) => (c === '#e8b4b8' ? '#ffb3ba' : palette[pastel.indexOf(c)] || c);
const shortDate = (s) => {
  if (!s) return '';
  const d = parseDay(s);
  return d.getDate() + ' ' + shortMonths[d.getMonth()];
};
const num = (v) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : n;
};
const hr = (n) => (Math.round(n * 10) / 10).toString().replace('.', ',');
const plural = (n, one, few, many) => {
  const a = n % 100,
    b = n % 10;
  return n + ' ' + (a > 10 && a < 15 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many);
};
const today = iso(new Date());
const views = ['day', 'week', 'month', 'agent', 'projects', 'money', 'income'];

export {
  within,
  today,
  palette,
  vivid,
  parseDay,
  num,
  hr,
  plural,
  $,
  iso,
  add,
  esc,
  shortDate,
  pad,
  weekdays,
  shortWeekdays,
  shortMonths,
  weekStart,
  months,
  views,
};

export const validDate = (v) =>
  v === '' ? '' : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && iso(parseDay(v)) === v ? v : null;
export const validTime = (v) => {
  if (v === '') return '';
  const m = typeof v === 'string' && v.match(/^(\d\d?):(\d\d)$/);
  return m && +m[1] < 24 && +m[2] < 60 ? pad(+m[1]) + ':' + m[2] : null;
};
