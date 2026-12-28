// Разговор во вкладке «Агент». С ключом Claude отвечает Claude, с ключом Gemini — Gemini, без них и про запас — модель Cloudflare.
import { CHAT, CHATSCH } from '../js/assistant/prompt.js';

const CLAUDE = 'claude-opus-5-6',
  // у каждой свой бесплатный лимит на день: кончился у первой, отвечает следующая
  GEMINI = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  FREE = '@cf/openai/gpt-oss-120b';

/* без ключа в секрете лежит off */
export const claudeKey = (env) => (env.ANTHROPIC_API_KEY?.startsWith('sk-ant-') ? env.ANTHROPIC_API_KEY : '');
export const geminiKey = (env) => (env.GEMINI_API_KEY?.length > 20 ? env.GEMINI_API_KEY : '');
/* история приходит с телефона: чередуются пользователь и агент, последним говорит пользователь */
export const goodHistory = (list) =>
  Array.isArray(list) &&
  list.length % 2 === 1 &&
  list.length < 200 &&
  list.every((m, i) => m?.role === (i % 2 ? 'assistant' : 'user') && typeof m.content === 'string' && m.content.trim());

const stop = (why) => Object.assign(new Error(why), { why });
/* текст модели → ответ нужной формы */
function read(raw, model, usage) {
  let v = raw;
  if (typeof v === 'string')
    try {
      v = JSON.parse(v.slice(v.indexOf('{'), v.lastIndexOf('}') + 1));
    } catch {
      v = null;
    }
  if (!v || typeof v.say !== 'string' || !Array.isArray(v.options)) throw stop('unclear');
  return { mode: 'chat', answer: v, model, usage };
}

async function failure(r) {
  const e = (await r.json().catch(() => null))?.error || {},
    text = String(e.message || '');
  if (r.status === 402 || /credit balance|billing/i.test(text)) return stop('credit');
  if (r.status === 401 || r.status === 403) return stop('claude');
  if (r.status === 413 || /prompt is too long/i.test(text)) return stop('large');
  if (r.status === 429 || r.status >= 500) return stop('busy');
  return Object.assign(stop('model'), { schema: r.status === 400 && /schema|grammar|compil/i.test(text) });
}
/* ответ идёт потоком: пока Claude думает, соединение не обрывается по тишине */
async function* events(body) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const part of body) {
    rest += decoder.decode(part, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
  }
}
async function claudeOnce(key, messages, schema) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLAUDE,
      max_tokens: 32000,
      stream: true,
      // фильтр изредка принимает обычный вопрос за опасный: тогда отвечает запасная модель Claude
      fallbacks: 'default',
      // инструкция и прежние реплики не меняются, повторно они стоят в двадцать раз дешевле
      cache_control: { type: 'ephemeral' },
      system: [
        {
          type: 'text',
          text: schema ? CHAT : CHAT + '\nСхема JSON: ' + JSON.stringify(CHATSCH),
          cache_control: { type: 'ephemeral' },
        },
      ],
      output_config: {
        effort: 'medium',
        ...(schema ? { format: { type: 'json_schema', schema: CHATSCH } } : {}),
      },
      messages,
    }),
  });
  if (!r.ok) throw await failure(r);
  let text = '',
    model = CLAUDE,
    end = '';
  const usage = {};
  for await (const e of events(r.body)) {
    if (e.type === 'message_start') {
      model = e.message?.model || model;
      Object.assign(usage, e.message?.usage);
    } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') text += e.delta.text;
    else if (e.type === 'message_delta') {
      end = e.delta?.stop_reason || end;
      Object.assign(usage, e.usage);
    } else if (e.type === 'error') throw stop('busy');
  }
  if (end === 'max_tokens') throw stop('long');
  if (end === 'refusal') throw stop('refusal');
  if (end !== 'end_turn') throw stop('unclear');
  return read(text, model, usage);
}
async function claude(key, messages) {
  try {
    return await claudeOnce(key, messages, true);
  } catch (e) {
    // схема не подошла: просим тот же JSON словами. Форма не удалась с первого раза: пробуем ещё раз
    if (e.schema) return claudeOnce(key, messages, false);
    if (e.why === 'unclear') return claudeOnce(key, messages, true);
    throw e;
  }
}
async function geminiFailure(r) {
  const e = (await r.json().catch(() => null))?.error || {},
    all = JSON.stringify(e);
  if (r.status === 401 || r.status === 403 || /API_KEY/.test(all)) return stop('key');
  if (/location is not supported/i.test(all)) return stop('place');
  if (r.status === 429) return stop(/PerDay/i.test(all) ? 'limit' : 'busy');
  return Object.assign(stop(r.status >= 500 ? 'busy' : 'model'), { schema: r.status === 400 });
}
async function geminiOnce(key, model, messages, signal, thinkingLevel, schema) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    signal,
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: schema ? CHAT : CHAT + '\nСхема JSON: ' + JSON.stringify(CHATSCH) }] },
      contents: messages.map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
      generationConfig: {
        maxOutputTokens: 32000,
        thinkingConfig: { thinkingLevel },
        ...(schema ? { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: CHATSCH } } } : {}),
      },
    }),
  });
  if (!r.ok) throw await geminiFailure(r);
  let text = '',
    end = '',
    usage;
  for await (const e of events(r.body)) {
    if (e.error) throw stop('busy');
    if (e.promptFeedback?.blockReason) throw stop('refusal');
    const c = e.candidates?.[0];
    for (const p of c?.content?.parts || []) if (!p.thought) text += p.text || '';
    end = c?.finishReason || end;
    usage = e.usageMetadata || usage;
  }
  if (end === 'MAX_TOKENS') throw stop('long');
  if (end !== 'STOP') throw stop(end ? 'refusal' : 'unclear');
  return read(text, model, usage);
}
/* Модели по очереди. Не ответила ни одна — отвечает запасная от Cloudflare.
   instead говорит приложению, кто должен был ответить и почему не ответил.
   Телефон ждёт пять минут: первой даём сто секунд, следующим меньше и думают они короче, остаток — запасной */
async function gemini(key, env, messages) {
  const started = Date.now(),
    passed = () => Date.now() - started;
  let instead;
  for (const model of GEMINI) {
    if (passed() > 110000) break;
    const late = passed() > 20000,
      signal = AbortSignal.timeout(late ? 50000 : 100000),
      once = (schema) => geminiOnce(key, model, messages, signal, late ? 'low' : 'medium', schema);
    try {
      return { ...(await once(true).catch((e) => (e.schema ? once(false) : Promise.reject(e)))), instead };
    } catch (e) {
      const why = e.why || 'busy';
      instead ||= { model, why };
      if (why === 'key' || why === 'place') break; // у остальных будет то же самое
    }
  }
  try {
    return { ...(await free(env, messages)), instead };
  } catch (e) {
    // у запасной тоже кончился лимит, а Gemini просто занята: через минуту она ответит, так и говорим
    if (instead.why === 'limit') throw e;
    throw stop(instead.why === 'key' ? 'gemini' : 'busy');
  }
}
async function free(env, messages) {
  const model = env.CHAT_MODEL || FREE;
  /* effort — сколько думать, schema — просить форму ответа схемой или словами */
  const run = async (effort, schema = true) => {
    const r = await env.AI.run(model, {
        messages: [{ role: 'system', content: schema ? CHAT : CHAT + '\nСхема JSON: ' + JSON.stringify(CHATSCH) }, ...messages],
        max_tokens: 6000,
        temperature: 0.3,
        reasoning_effort: effort,
        ...(schema
          ? { response_format: { type: 'json_schema', json_schema: { name: 'chat', strict: true, schema: CHATSCH } } }
          : {}),
      }),
      c = r?.choices?.[0];
    if (c?.finish_reason === 'length') throw stop('long');
    return read(c?.message?.content ?? r?.response, model.split('/').pop(), r?.usage);
  };
  // на большом плане раздумья съедают весь ответ за две минуты: сразу думаем коротко
  const big = messages.some((m) => m.role === 'user' && m.content.length > 5000);
  try {
    return await run(big ? 'low' : 'medium');
  } catch (e) {
    if (e.why === 'long' && !big) return run('low');
    if (e.why ? e.why !== 'unclear' : !/5004|5006|invalid|schema/i.test(String(e.message))) throw e;
    return run('low', false);
  }
}

/* Думает до минуты и дольше. Телефон рвёт молчащее соединение, поэтому шлём пробелы, а в конце сам ответ:
   для JSON пробелы в начале ничего не значат. Код ответа уже ушёл, ошибка приходит внутри, полем error */
export function chat(env, messages, reason, headers) {
  const { readable, writable } = new TransformStream(),
    out = writable.getWriter(),
    bytes = new TextEncoder(),
    put = (s) => out.write(bytes.encode(s)).catch(() => {});
  const beat = setInterval(() => put(' '), 5000);
  const work = (async () => {
    let result;
    try {
      const paid = claudeKey(env),
        google = geminiKey(env);
      result = paid
        ? await claude(paid, messages)
        : google
          ? await gemini(google, env, messages)
          : await free(env, messages);
    } catch (e) {
      result = { error: e.why || reason(e) || 'model' };
    }
    clearInterval(beat);
    await put(JSON.stringify(result));
    await out.close().catch(() => {});
  })();
  put(' ');
  return { response: new Response(readable, { headers: { ...headers, 'Content-Type': 'application/json' } }), work };
}
