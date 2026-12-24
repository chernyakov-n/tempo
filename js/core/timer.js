import { num } from './common.js';

/* Учёт времени. У задачи, над которой работают сейчас, run — когда начали (мс), f — сколько часов уже ушло. */
const HOUR = 36e5,
  LIMIT = 10; // столько часов подряд над одним делом не сидят: значит, отсчёт забыли остановить
const elapsed = (x, at) => Math.max(0, (at - num(x.run)) / HOUR);
const forgotten = (x, at = Date.now()) => !!x.run && elapsed(x, at) > LIMIT;
/* сколько часов ушло к этому моменту; забытый отсчёт дополняет время только до оценки */
const spent = (x, at = Date.now()) =>
  num(x.f) + (!x.run ? 0 : forgotten(x, at) ? Math.max(0, num(x.h) - num(x.f)) : elapsed(x, at));
function stopTimer(x, at = Date.now()) {
  const f = Math.round(spent(x, at) * 100) / 100;
  return { ...x, f: f || (x.f ?? ''), run: '' };
}
const span = (hours) => {
  const m = Math.round(hours * 60),
    h = Math.floor(m / 60);
  // неразрывные пробелы: число не отрывается от «ч» и «мин»
  return [h ? h + '\u00a0ч' : '', m % 60 || !h ? (m % 60) + '\u00a0мин' : ''].filter(Boolean).join('\u00a0');
};

export { spent, forgotten, stopTimer, span, HOUR };
