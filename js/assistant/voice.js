import { renderCommandBar, runAgent } from './preview.js';
import { localRun } from './local.js';
import { sendChat } from './chat.js';
import { $ } from '../core/common.js';
import { nativeBridge, notifyNative } from '../data/store.js';
import { agentEnabled, voiceKey } from './groq.js';
import { setCommand, setVoice, voiceMode } from '../ui/command.js';
import { toast, hideToast } from '../ui/dialogs.js';
import { onViewChange, view } from '../ui/navigation.js';
import { startMeter, stopMeter, feedLevel, meterStream } from './meter.js';

/* голос: Whisper по ключу OpenAI, иначе встроенное распознавание */
let rec = null,
  mr = null,
  srec = null,
  take = 0, // номер записи: текст отменённой или уже отправленной в поле не возвращается
  blind = false, // Whisper: слова появятся только после остановки
  sendAfter = false, // «Отправить» нажали до расшифровки
  vbase = '',
  vmute = false, // iPhone ещё пришлёт текст записи, которая уже не нужна
  again = false; // микрофон нажали, пока прошлая запись закрывается
const SR = window.SpeechRecognition || window.webkitSpeechRecognition,
  ready = () => (agentEnabled() ? 'Проверь и отправь' : 'Проверь текст'),
  DEAF = 'Ничего не расслышал, попробуй ещё раз.',
  said = () => $('#qi').value.trim(),
  decoding = () => (sendAfter ? 'Расшифровываю и отправлю…' : 'Расшифровываю…');
function micUI() {
  renderCommandBar();
  $('#mic').hidden =
    !nativeBridge && !(voiceKey() && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) && !SR;
}
function begin(kind, whisper) {
  rec = kind;
  blind = whisper;
  sendAfter = false;
  $('#cmd').classList.toggle('blind', blind);
  startMeter();
  setVoice('rec', 'Слушаю');
}
/* запись закончилась. note — что пошло не так */
function finish(note) {
  const send = sendAfter && !note;
  rec = null;
  sendAfter = false;
  stopMeter();
  setVoice(said() ? 'done' : '', note || (said() ? ready() : ''));
  if (send) submit();
}
/* закончить запись и не ждать её текста */
function drop() {
  take++;
  again = sendAfter = false;
  if (rec === 'native') vmute = true;
  stopVoice();
  if (rec !== 'native') rec = srec = null;
  stopMeter();
}
function cancel() {
  const text = said();
  drop();
  setCommand('');
  setVoice('', '');
  if (text)
    toast('Текст стёрт', () => {
      setCommand(text);
      setVoice('done', ready());
    });
}
window.__voice = (ev, t) => {
  if (ev === 'level') {
    if (rec === 'native' && !vmute) feedLevel(t);
    return;
  }
  if (vmute) {
    if (ev === 'final' || ev === 'error') {
      vmute = false;
      rec = null;
      if (again) {
        again = false;
        toggleVoice();
      }
    }
    return;
  }
  if (rec !== 'native') return; // запись уже закончена
  const put = () => {
    if (t) setCommand([vbase, t].filter(Boolean).join(' '));
  };
  if (ev === 'partial') put();
  else if (ev === 'busy') {
    stopMeter();
    setVoice('busy', decoding());
  } else if (ev === 'final') {
    put();
    finish(t ? '' : DEAF);
  } else finish(t);
};
/* Chrome на компьютере умеет распознавать и мерить громкость сразу. Safari и телефоны могут
   отдать микрофон только кому-то одному, поэтому там след голоса просто дышит */
async function hearLevel() {
  const session = srec;
  if (!navigator.mediaDevices?.getUserMedia || !window.chrome) return;
  if (!matchMedia('(hover:hover) and (pointer:fine)').matches) return;
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (srec === session && rec === 'sr') meterStream(st, true);
    else st.getTracks().forEach((t) => t.stop());
  } catch (e) {}
}
function stopVoice() {
  if (rec === 'native') {
    notifyNative({ t: 'voice', on: false });
    return;
  }
  if (mr && mr.state === 'recording') mr.stop();
  if (srec)
    try {
      srec.stop();
    } catch (e) {}
}
async function toggleVoice() {
  hideToast(); // «Текст стёрт» от прошлой записи лёг бы поверх новой
  if (vmute) {
    again = true;
    setVoice('busy', 'Секунду…');
    return;
  }
  if (rec) {
    stopVoice();
    // последние слова iPhone присылает чуть позже
    if (rec === 'native') {
      stopMeter();
      setVoice('busy', 'Дописываю…');
    }
    return;
  }
  const key = voiceKey(),
    mine = ++take;
  vbase = said();
  if (nativeBridge) {
    begin('native', !!key);
    notifyNative({ t: 'voice', on: true, key });
    return;
  }
  if (key && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: true }),
        chunks = [];
      mr = new MediaRecorder(st);
      begin('whisper', true);
      meterStream(st);
      mr.ondataavailable = (ev) => {
        if (ev.data.size) chunks.push(ev.data);
      };
      mr.onstop = async () => {
        st.getTracks().forEach((t) => t.stop());
        if (mine !== take) return;
        rec = null;
        stopMeter();
        setVoice('busy', decoding());
        const type = mr.mimeType || 'audio/mp4',
          blob = new Blob(chunks, { type }),
          ext = type.includes('webm') ? 'webm' : type.includes('ogg') ? 'ogg' : 'm4a';
        try {
          const fd = new FormData();
          fd.append('file', blob, 'voice.' + ext);
          const groq = key.startsWith('gsk_');
          fd.append('model', groq ? 'whisper-large-v3-turbo' : 'whisper-1');
          fd.append('language', 'ru');
          const r = await fetch(
            groq
              ? 'https://api.groq.com/openai/v1/audio/transcriptions'
              : 'https://api.openai.com/v1/audio/transcriptions',
            { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd },
          );
          if (!r.ok)
            throw new Error(
              r.status === 401
                ? 'ключ Whisper не подходит'
                : r.status === 429
                  ? 'лимит Groq на сейчас исчерпан, попробуй через минуту'
                  : 'Whisper ответил ' + r.status,
            );
          const t = ((await r.json()).text || '').trim();
          if (mine !== take) return;
          if (t) setCommand([said(), t].filter(Boolean).join(' '));
          finish(t ? '' : DEAF);
        } catch (err) {
          if (mine === take) finish('Не получилось: ' + err.message);
        }
      };
      mr.start();
    } catch (err) {
      finish('Нет доступа к микрофону. Разреши его в настройках браузера.');
    }
    return;
  }
  if (SR) {
    srec = new SR();
    srec.lang = 'ru-RU';
    srec.interimResults = true;
    srec.continuous = true;
    let fin = '',
      fail = '';
    srec.onresult = (ev) => {
      if (mine !== take) return;
      let tmp = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) fin += r[0].transcript;
        else tmp += r[0].transcript;
      }
      setCommand([vbase, (fin + tmp).trim()].filter(Boolean).join(' '));
    };
    srec.onend = () => {
      if (mine !== take) return;
      srec = null;
      finish(fail);
    };
    srec.onerror = (ev) => {
      fail =
        ev.error === 'not-allowed'
          ? 'Микрофон не разрешён.'
          : ev.error === 'no-speech'
            ? DEAF
            : 'Распознавание остановилось: ' + ev.error;
    };
    try {
      srec.start();
      begin('sr', false);
      hearLevel();
    } catch (e) {
      rec = null;
    }
  }
}
$('#mic').addEventListener('click', toggleVoice);
$('#vt').addEventListener('click', toggleVoice);
$('#vx').addEventListener('click', cancel);
/* ушли в раздел, где строки команды нет: запись закрываем, набранное остаётся */
onViewChange(() => {
  if (!voiceMode() || !$('#qa').hidden) return;
  drop();
  setVoice('', '');
});

function submit() {
  if (again) return;
  // слов ещё не видно: сначала расшифровка, потом отправка
  if ((rec && blind) || voiceMode() === 'busy') {
    sendAfter = true;
    if (voiceMode() === 'rec') stopVoice();
    else setVoice('busy', decoding());
    return;
  }
  const text = said();
  if (!text) return;
  if (rec) {
    drop();
    setVoice('done', ready());
  }
  if (view === 'agent') sendChat(text);
  else if (agentEnabled()) runAgent(text);
  else localRun(text);
}
$('#qa').addEventListener('submit', (e) => {
  e.preventDefault();
  submit();
});

export { micUI };
