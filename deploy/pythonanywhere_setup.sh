#!/usr/bin/env bash
# Автонастройка «Журнала учителя» на PythonAnywhere.
#
# Использование (в Bash-консоли PythonAnywhere):
#   cd ~ && git clone https://github.com/Dimasikck/teacher-journal.git && cd teacher-journal
#   bash deploy/pythonanywhere_setup.sh
#
# Переменные окружения (по желанию):
#   PA_PYTHON      — версия интерпретатора (по умолчанию python3.13)
#   APP_DIR        — каталог проекта (по умолчанию ~/teacher-journal)
#   ADMIN_USER / ADMIN_PASSWORD — создать учётную запись учителя без вопросов
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/teacher-journal}"
VENV="$HOME/.venvs/teacher-journal"
PY="${PA_PYTHON:-python3.13}"

echo "== 1. virtualenv и зависимости =="
if [ ! -d "$VENV" ]; then
  "$PY" -m venv "$VENV"
fi
"$VENV/bin/pip" install --quiet --upgrade pip
"$VENV/bin/pip" install --quiet -r "$APP_DIR/requirements.txt"

echo "== 2. .env с секретным ключом =="
if [ ! -f "$APP_DIR/.env" ]; then
  KEY="$("$VENV/bin/python" -c 'import secrets; print(secrets.token_hex(32))')"
  printf 'SECRET_KEY=%s\n' "$KEY" > "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  echo "создан .env (SECRET_KEY сгенерирован автоматически)"
fi

echo "== 3. База данных (SQLite в instance/) =="
cd "$APP_DIR"
mkdir -p "$APP_DIR/instance"
"$VENV/bin/flask" --app wsgi:app init-db

echo "== 4. WSGI-конфигурация =="
WSGI="/var/www/${USER}_pythonanywhere_com_wsgi.py"
if [ -f "$WSGI" ]; then
  cat > "$WSGI" <<EOF
# Точка входа для PythonAnywhere
import sys
sys.path.insert(0, '$APP_DIR')
from wsgi import application
EOF
  echo "обновлён $WSGI"
else
  echo "файл $WSGI не найден — создайте веб-приложение во вкладке Web"
  echo "и пропишите в WSGI-файле строку: from wsgi import application"
fi

echo "== 5. Учётная запись учителя =="
if [ -n "${ADMIN_USER:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  "$VENV/bin/flask" --app wsgi:app create-user \
    --username "$ADMIN_USER" --password "$ADMIN_PASSWORD" --teacher "$ADMIN_USER" || true
else
  echo "Создайте учётную запись:"
  echo "  $VENV/bin/flask --app wsgi:app create-user"
  echo "Сменить пароль:"
  echo "  $VENV/bin/flask --app wsgi:app change-password --username <логин>"
  echo "(демо-данные: $VENV/bin/python seed.py)"
fi

cat <<EOF

Готово. Осталось настроить вкладку Web:
  Source code / Working directory : $APP_DIR
  Virtualenv                      : $VENV
  Static files: /static/          : $APP_DIR/app/static
  Security → Force HTTPS          : включить
Затем нажмите Reload.
EOF