// Агент в облаке Cloudflare (программа лежит в cloud/worker.js).
// Подключение — одна ссылка вида https://имя.workers.dev/#пароль. Пароль уходит только в заголовке.
export function cloudLink(value) {
  const m = /^(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev)\/?#([A-Za-z0-9_-]{32,})$/.exec(value || '');
  return m && { url: m[1] + '/', key: m[2] };
}
const REASONS = {
  key: 'пароль облака не подходит, вставь ссылку заново',
  setup: 'в облаке не задан пароль, запусти настройку ещё раз',
  often: 'слишком часто, подожди минуту',
  limit: 'бесплатный лимит на сегодня исчерпан, обновится в 03:00 по Минску',
  busy: 'модель сейчас перегружена, попробуй через минуту',
  large: 'слишком много текста, раздели команду',
  long: 'ответ не поместился, раздели на две части',
  unclear: 'модель ответила непонятно, попробуй ещё раз',
  request: 'облачную программу нужно обновить',
  claude: 'ключ Claude не подходит, проверь его в настройке облака',
  gemini: 'ключ Gemini не подходит, проверь его в настройке облака',
  credit: 'на счёте Claude API закончились деньги',
  refusal: 'модель отказалась отвечать, скажи иначе',
};
async function call(link, init, ms, again = true) {
  const ab = new AbortController(),
    t = setTimeout(() => ab.abort(), ms);
  let r, j;
  try {
    r = await fetch(link.url, {
      ...init,
      signal: ab.signal,
      headers: { Authorization: 'Bearer ' + link.key, 'Content-Type': 'application/json' },
    });
    j = await r.json().catch(() => null);
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('облако долго не отвечает');
    // мобильная сеть и VPN иногда рвут соединение. Повтор безопасен: облако только предлагает правки
    if (again) return call(link, init, ms, false);
    throw new Error('нет связи с облаком');
  } finally {
    clearTimeout(t);
  }
  if (!r.ok || !j || typeof j !== 'object' || j.error)
    throw new Error(REASONS[j?.error] || 'облако ответило ошибкой ' + r.status);
  return j;
}
export const checkCloud = (link) => call(link, { method: 'GET' }, 15000);
export async function requestCloud(link, text, c, mode = 'tasks') {
  const j = await call(link, { method: 'POST', body: JSON.stringify({ mode, text, context: c.text }) }, 60000);
  // программа в облаке обновляется отдельно от приложения и может ещё не знать про деньги
  if (mode !== 'tasks' && j.mode !== mode) throw new Error('облачную программу нужно обновить');
  return j;
}
/* разговор: облако ничего не хранит, поэтому каждый раз уходит вся переписка. Сам запрос не повторяем: он платный */
export const requestChat = (link, messages) =>
  call(link, { method: 'POST', body: JSON.stringify({ mode: 'chat', messages }) }, 300000, false);
