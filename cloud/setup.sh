#!/bin/bash
# Агент «Темпа» в Cloudflare: вход, запуск программы, пароль, ссылка в буфер обмена.
# Можно запускать повторно: пароль и ссылка сохраняются. Новый пароль: setup.sh --new-key
# Кто отвечает во вкладке «Агент»: setup.sh --gemini или setup.sh --claude спросит ключ API и сохранит его в Связке ключей.
# Убрать: setup.sh --no-gemini, setup.sh --no-claude. Если есть оба ключа, отвечает Claude
set -euo pipefail
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
W=(${WRANGLER:-npx --yes wrangler@4.177.0})
KC=(-a tempo -s tempo-agent)
KA=(-a tempo -s tempo-claude)
KG=(-a tempo -s tempo-gemini)
umask 077
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

if [ "${1:-}" = "--no-claude" ]; then security delete-generic-password "${KA[@]}" >/dev/null 2>&1 || true; fi
if [ "${1:-}" = "--claude" ]; then
  echo "Вставь ключ Claude API (sk-ant-…) и нажми Enter. На экране он не появится."
  read -rs claude
  echo
  [[ "$claude" =~ ^sk-ant-[A-Za-z0-9_-]{20,}$ ]] || { echo "Это не похоже на ключ Claude API. Ничего не изменил."; exit 1; }
  printf 'add-generic-password -U -a tempo -s tempo-claude -w "%s"\n' "$claude" | security -i
fi
claude=$(security find-generic-password "${KA[@]}" -w 2>/dev/null || true)

if [ "${1:-}" = "--no-gemini" ]; then security delete-generic-password "${KG[@]}" >/dev/null 2>&1 || true; fi
if [ "${1:-}" = "--gemini" ]; then
  echo "Скопируй ключ Gemini API кнопкой копирования в Google AI Studio, вернись сюда и нажми Enter. Вставлять не нужно."
  read -rs gemini
  # вслепую ключ легко вставить дважды или не целиком, поэтому берём его из буфера сами
  [ -n "$gemini" ] || gemini=$(pbpaste | tr -d '[:space:]')
  half=$((${#gemini} / 2))
  if [ "$half" -ge 30 ] && [ "${gemini:0:half}" = "${gemini:half}" ]; then gemini=${gemini:0:half}; fi
  [[ "$gemini" =~ ^[A-Za-z0-9._-]{30,}$ && ! "$gemini" =~ ^(sk-|gsk_) ]] || { echo "В буфере не ключ Gemini API. Скопируй ключ и запусти команду ещё раз. Ничего не изменил."; exit 1; }
  echo "Взял ключ: начинается на ${gemini:0:3}, символов ${#gemini}."
  echo "Проверяю ключ у Google (новый ключ начинает работать примерно через минуту)"
  code=
  for _ in $(seq 1 9); do
    code=$(printf 'header = "x-goog-api-key: %s"\n' "$gemini" | curl -s -m 15 -K - -o /dev/null -w '%{http_code}' https://generativelanguage.googleapis.com/v1beta/models/gemini-helium || true)
    [ "$code" = 200 ] && break
    sleep 8
  done
  case "$code" in
    200) ;;
    400 | 401 | 403) echo "Google не признаёт этот ключ (ответ $code). Скопируй его ещё раз кнопкой копирования или создай новый. Ничего не изменил."; exit 1 ;;
    *) echo "Google сейчас не отвечает как надо (ответ ${code:-нет}). Попробуй через пару минут. Ничего не изменил."; exit 1 ;;
  esac
  printf 'add-generic-password -U -a tempo -s tempo-gemini -w "%s"\n' "$gemini" | security -i
fi
gemini=$(security find-generic-password "${KG[@]}" -w 2>/dev/null || true)

echo "1/3 Вход в Cloudflare"
if "${W[@]}" whoami 2>&1 | grep -q "not authenticated"; then
  echo "Сейчас откроется браузер. Войди в свой аккаунт и нажми Allow (Authorize)."
  "${W[@]}" login --scopes account:read user:read workers:write workers_scripts:write ai:write
fi

old=$(security find-generic-password "${KC[@]}" -w 2>/dev/null || true)
key=${old##*#}
if [ "${1:-}" = "--new-key" ] || [ ${#key} -lt 32 ]; then key=$(openssl rand -hex 24); fi
# пропущенный секрет Cloudflare не удаляет, поэтому без ключа пишем off
printf '{"AGENT_KEY":"%s","ANTHROPIC_API_KEY":"%s","GEMINI_API_KEY":"%s"}' "$key" "${claude:-off}" "${gemini:-off}" > "$TMP/secrets.json"

echo "2/3 Запускаю программу. Если спросит про адрес workers.dev, согласись и придумай любое имя латиницей."
WRANGLER_OUTPUT_FILE_PATH="$TMP/out.ndjson" "${W[@]}" deploy --secrets-file "$TMP/secrets.json"
url=$(grep -oE 'https://[a-z0-9.-]+\.workers\.dev' "$TMP/out.ndjson" | tail -1 || true)
[ -n "$url" ] || { echo "Адрес программы не найден. Скопируй текст выше и пришли его Claude."; exit 1; }
printf 'add-generic-password -U -a tempo -s tempo-agent -w "%s/#%s"\n' "$url" "$key" | security -i

echo "3/3 Проверяю связь (новый адрес может просыпаться пару минут)"
ok=
for _ in $(seq 1 12); do
  if printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -s -m 20 -K - "$url/" | grep -q '"ok":true'; then ok=1; break; fi
  sleep 5
done
[ -n "$ok" ] || { echo "Программа запущена, но пока не отвечает. Запусти эту же команду ещё раз через пару минут."; exit 1; }
printf '%s/#%s' "$url" "$key" | pbcopy
echo
if [ -n "$claude" ]; then echo "Во вкладке «Агент» отвечает Claude."
elif [ -n "$gemini" ]; then echo "Во вкладке «Агент» отвечает Gemini, про запас модель Cloudflare."
else echo "Во вкладке «Агент» отвечает модель Cloudflare. Подключить другую: setup.sh --gemini или setup.sh --claude"; fi
echo "Готово. Ссылка агента уже в буфере обмена, никому её не показывай."
echo "«Темп» → шестерёнка → сними «Работать без API» → вставь в «Ссылка агента или ключ» → Сохранить."
