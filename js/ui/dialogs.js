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
$('#tu').addEventListener('click', () => {
  if (undo) undo();
  undo = null;
  $('#toast').classList.remove('on');
});
/* на телефоне клавиатура сама не выскакивает, чтобы не толкать окно, пока оно выезжает */
const focusPC = (s) => {
  if (matchMedia('(hover:hover) and (pointer:fine)').matches) $(s).focus({ preventScroll: true });
};
function show(s) {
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

export { toast, onClose, show, focusPC, close, undo };
