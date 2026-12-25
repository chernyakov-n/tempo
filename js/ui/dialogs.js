import { $ } from '../core/common.js';

let undo = null,
  tm;
const closeActions = [];
function onClose(fn) {
  closeActions.push(fn);
}
/* с кнопкой «Отменить» висит чуть дольше; ошибкам время задают отдельно */
function toast(t, fn, ms = fn ? 4000 : 2500) {
  $('#tt').textContent = t;
  undo = fn;
  $('#tu').hidden = !fn;
  $('#toast').classList.add('on');
  clearTimeout(tm);
  tm = setTimeout(() => $('#toast').classList.remove('on'), ms);
}
function hideToast() {
  undo = null;
  clearTimeout(tm);
  $('#toast').classList.remove('on');
}
$('#tu').addEventListener('click', () => {
  if (undo) undo();
  hideToast();
});
/* на телефоне клавиатура сама не выскакивает, чтобы не толкать окно, пока оно выезжает */
const focusPC = (s) => {
  if (matchMedia('(hover:hover) and (pointer:fine)').matches) $(s).focus({ preventScroll: true });
};
function show(s) {
  window.getSelection?.()?.removeAllRanges();
  $(s + ' .sheet').scrollTop = 0;
  lockSync(true);
  $(s).classList.add('on');
}
const close = () => {
  document.querySelectorAll('.ov.on').forEach((el) => el.classList.remove('on'));
  closeActions.forEach((fn) => fn());
};
$('#fc').addEventListener('click', close);
$('#pc').addEventListener('click', close);
for (const o of ['#ov', '#pov'])
  $(o).addEventListener('click', (e) => {
    if (e.target === $(o)) close();
  });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close();
});
let lockY = 0;
const lockSync = (f) => {
  const on = f === true || !!document.querySelector('.ov.on'),
    H = document.documentElement;
  if (on && !H.classList.contains('lock')) {
    lockY = scrollY;
    document.body.style.top = -lockY + 'px';
    H.classList.add('lock');
  } else if (!on && H.classList.contains('lock')) {
    H.classList.remove('lock');
    document.body.style.top = '';
    scrollTo(0, lockY);
  }
};
const mo = new MutationObserver(() => lockSync());
document
  .querySelectorAll('.ov')
  .forEach((o) => mo.observe(o, { attributes: true, attributeFilter: ['class'] }));

/* Клавиатура закрывает низ экрана, а iPhone вместо окна сдвигает всю страницу: заголовок уезжает, прокрутка упирается.
   Поэтому ужимаем окно до видимой части, дальше оно прокручивается само, и подводим к нему поле, в которое пишут */
const visible = window.visualViewport;
let gaps = '';
function reveal(field, sheet) {
  const box = (field.closest('label, .give, .sadd') || field).getBoundingClientRect(),
    view = sheet.getBoundingClientRect(),
    head = sheet.querySelector('.shh')?.offsetHeight || 0,
    below = box.bottom + 20 - view.bottom,
    above = view.top + head + 8 - box.top;
  if (below > 0) sheet.scrollBy({ top: below, behavior: 'smooth' });
  else if (above > 0) sheet.scrollBy({ top: -above, behavior: 'smooth' });
}
function fitKeyboard(moved) {
  const field = document.activeElement,
    ov = field?.closest?.('.ov.on'),
    box = ov?.getBoundingClientRect(),
    // innerHeight здесь не годится: в одних версиях iOS он уменьшается вместе с клавиатурой, в других нет
    from = visible.pageTop - scrollY,
    open = !!ov && box.height - visible.height > 100,
    top = open ? Math.max(0, Math.round(from - box.top)) : 0,
    bottom = open ? Math.max(0, Math.round(box.bottom - from - visible.height)) : 0,
    changed = gaps !== (gaps = top + ' ' + bottom);
  if (changed) {
    document.documentElement.style.setProperty('--ov-top', top + 'px');
    document.documentElement.style.setProperty('--ov-bottom', bottom + 'px');
  }
  if (open && (changed || moved)) reveal(field, ov.querySelector('.sheet'));
}
if (visible) {
  visible.addEventListener('resize', () => fitKeyboard());
  visible.addEventListener('scroll', () => fitKeyboard());
  document.addEventListener('focusin', () => requestAnimationFrame(() => fitKeyboard(true)));
  document.addEventListener('focusout', () => requestAnimationFrame(() => fitKeyboard()));
}

export { toast, hideToast, onClose, show, focusPC, close, undo };
