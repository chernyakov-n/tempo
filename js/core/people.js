import { database } from '../data/store.js';

/* Кто делает задачу. В поле w: 'me' или пусто — я сам, иначе имя того, кому поручено. 'roma' осталось от старых записей */
const who = (x) => (!x?.w || x.w === 'me' ? '' : x.w === 'roma' ? 'Рома' : x.w);
/* кому уже поручали: чаще всего — первым */
function people() {
  const count = new Map();
  for (const x of Object.values(database.items || {})) {
    const name = !x.del && who(x);
    if (name) count.set(name, (count.get(name) || 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}
const low = (s) => s.toLowerCase().replace(/ё/g, 'е');
/* одно и то же имя с разными буквами не должно стать двумя людьми */
const cleanName = (raw) => {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (/^(я|сам|сама)$/i.test(name)) return '';
  return people().find((p) => low(p) === low(name)) || name;
};
/* имя в любом падеже: «Пете», «Петю» → «Петя» */
const ENDING = '(?:а|я|е|и|ы|у|ю|ь|й|ой|ей|ою|ею|ом|ем|ью)?';
function samePerson(name, word) {
  const stem = low(name.split(' ')[0]).replace(/[аеиоуыюяьй]+$/, '');
  return stem.length > 1 && new RegExp('^' + stem.replace(/[^а-яa-z0-9]/g, '.') + ENDING + '$').test(low(word));
}
const ORDER = /(?:поручи|поручить|делегируй|делегировать|передай|отдай)\s+(?:это\s+)?([а-яёa-z]+)/i;
/* «поручи Пете монтаж», «монтаж на Пете». Незнакомое имя берём как сказано, его видно в форме */
function personIn(text) {
  const order = text.match(ORDER)?.[1],
    on = [...text.matchAll(/(?:^|\s)на\s+([а-яёa-z]+)/gi)].map((m) => m[1]);
  for (const word of [order, ...on].filter(Boolean)) {
    const known = people().find((p) => samePerson(p, word));
    if (known) return known;
  }
  return order && /^[А-ЯЁA-Z]/.test(order) ? order : '';
}

/* «созвон с Мариной»: с ней встречаются, а не поручают ей. Имя звучит только после «с» */
function onlyWith(name, text) {
  const said = [...String(text ?? '').matchAll(/(?:(^|[^а-яёa-z])(со?)\s+)?([а-яёa-z]+)/gi)].filter((m) => samePerson(name, m[3]));
  return said.length > 0 && said.every((m) => m[2]);
}

export { who, people, cleanName, personIn, onlyWith };
