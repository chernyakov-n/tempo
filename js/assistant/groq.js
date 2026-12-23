import { config, storage } from '../data/store.js';
import { MODES } from './prompt.js';
import { cloudLink, requestCloud } from './cloud.js';

/* агент: фраза → модель → список правок → подтверждение. Модель отвечает через облако Никиты
   (ссылка workers.dev) или Groq (ключ gsk_). Без них работает обычный разбор */
const AG = { url: 'https://api.groq.com/openai/v1/', model: 'openai/gpt-oss-120b' };
export const validKey = (key) => /^(gsk_|sk-)\S{16,}$/.test(key || '') || !!cloudLink(key);
export const withoutApi = () => storage.get('tempo-no-api') ?? !validKey(config.oai);
const activeKey = () => (!withoutApi() && validKey(config.oai) ? config.oai : '');
// облако голос не расшифровывает: для него остаётся диктовка телефона или браузера
export const voiceKey = () => (cloudLink(activeKey()) ? '' : activeKey());
const groqEnabled = () => activeKey().startsWith('gsk_');
export const cloudEnabled = () => !!cloudLink(activeKey());
export const agentEnabled = () => groqEnabled() || cloudEnabled();
export const requestAgent = (text, c, mode = 'tasks') =>
  cloudEnabled() ? requestCloud(cloudLink(activeKey()), text, c, mode) : requestGroq(text, c, mode);
async function requestGroq(text, c, mode = 'tasks') {
  const { system, schema } = MODES[mode];
  const body = {
    model: AG.model,
    reasoning_effort: 'medium',
    max_completion_tokens: 3000,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: c.text + '\n\nФраза пользователя: ' + text },
    ],
  };
  const go = async (rf) => {
    const ab = new AbortController(),
      t = setTimeout(() => ab.abort(), 40000);
    try {
      return await fetch(AG.url + 'chat/completions', {
        method: 'POST',
        signal: ab.signal,
        headers: { Authorization: 'Bearer ' + config.oai, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, response_format: rf }),
      });
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'Groq долго не отвечает' : 'нет связи с Groq');
    } finally {
      clearTimeout(t);
    }
  };
  let r = await go({ type: 'json_schema', json_schema: { name: 'plan', strict: true, schema } });
  if (r.status === 400) {
    body.messages[0].content = system + '\nСхема JSON: ' + JSON.stringify(schema);
    r = await go({ type: 'json_object' });
  }
  if (!r.ok) {
    const s = +r.headers.get('retry-after');
    throw new Error(
      r.status === 401
        ? 'ключ Groq не подходит'
        : r.status === 403
          ? 'Groq не пускает с этого ключа или из этой сети'
          : r.status === 429
            ? 'лимит Groq исчерпан, попробуй ' +
              (s ? (s < 90 ? `через ${Math.ceil(s)} с` : `через ${Math.ceil(s / 60)} мин`) : 'чуть позже')
            : r.status === 413
              ? 'слишком много текста для бесплатного лимита Groq'
              : 'Groq ответил ' + r.status,
    );
  }
  const j = await r.json(),
    h = j.choices?.[0];
  if (h?.finish_reason === 'length') throw new Error('ответ не поместился, раздели команду на две');
  try {
    const o = JSON.parse(h.message.content);
    if (!o || typeof o !== 'object') throw 0;
    return o;
  } catch (e) {
    throw new Error('Groq ответил непонятно, попробуй ещё раз');
  }
}

export { groqEnabled, requestGroq, AG };
