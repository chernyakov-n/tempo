// Память агента о пользователе: строки meta.about, те же, что в настройках. Чат стирают, память остаётся.
import { database, persist, planMeta, rebuild } from '../data/store.js';

const MAX = 4000; // как у поля в настройках
const text = () => planMeta.about || '',
  plain = (v) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(),
  known = (fact) => text().split('\n').some((x) => plain(x) === plain(fact));
export function writeMemory(about) {
  database.meta = { ...database.meta, about, u: Date.now() };
  rebuild();
  persist(true);
}
/* дописывает новое в конец и возвращает то, что записал. full — место кончилось */
export function remember(facts) {
  const kept = [];
  let about = text().trimEnd(),
    full = false;
  for (const fact of facts) {
    if (!plain(fact) || known(fact) || kept.some((x) => plain(x) === plain(fact))) continue;
    const next = about ? about + '\n' + fact : fact;
    if (next.length > MAX) {
      full = true;
      continue;
    }
    about = next;
    kept.push(fact);
  }
  if (kept.length) writeMemory(about);
  return { kept, full };
}
/* возвращает прежний текст, чтобы можно было передумать */
export function forget(fact) {
  const before = text();
  writeMemory(before.split('\n').filter((x) => plain(x) !== plain(fact)).join('\n'));
  return before;
}
export const hasMemory = () => !!text().trim();
