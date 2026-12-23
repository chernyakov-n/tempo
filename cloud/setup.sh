#!/bin/bash
# Агент «Темпа» в Cloudflare: вход, запуск программы, пароль, ссылка в буфер обмена.
# Можно запускать повторно: пароль и ссылка сохраняются. Новый пароль: setup.sh --new-key
set -euo pipefail
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
W=(${WRANGLER:-npx --yes wrangler@4.177.0})
KC=(-a tempo -s tempo-agent)
umask 077
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "1/3 Вход в Cloudflare"
if "${W[@]}" whoami 2>&1 | grep -q "not authenticated"; then
  echo "Сейчас откроется браузер. Войди в свой аккаунт и нажми Allow (Authorize)."
  "${W[@]}" login --scopes account:read user:read workers:write workers_scripts:write ai:write
fi

old=$(security find-generic-password "${KC[@]}" -w 2>/dev/null || true)
key=${old##*#}
if [ "${1:-}" = "--new-key" ] || [ ${#key} -lt 32 ]; then key=$(openssl rand -hex 24); fi
printf '{"AGENT_KEY":"%s"}' "$key" > "$TMP/secrets.json"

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
echo "Готово. Ссылка агента уже в буфере обмена, никому её не показывай."
echo "«Темп» → шестерёнка → сними «Работать без API» → вставь в «Ссылка агента или ключ» → Сохранить."
