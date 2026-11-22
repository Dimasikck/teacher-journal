"""Конфигурация приложения.

Пути к БД и секреты берутся из переменных окружения / файла .env,
что позволяет одинаково работать локально и на PythonAnywhere.
"""
import os
from datetime import timedelta

from dotenv import load_dotenv

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))


def _db_url() -> str:
    """SQLite по умолчанию, при желании — MySQL через DATABASE_URL."""
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        # Файл БД всегда лежит в instance/ (не попадает в git).
        return "sqlite:///" + os.path.join(BASE_DIR, "instance", "teacher.db")
    # Совместимость с Heroku-стилем: postgres:// -> postgresql://
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql://", 1)
    return url


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY") or "dev-only-secret-change-me"
    SQLALCHEMY_DATABASE_URI = _db_url()
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    # Храним время в UTC; значения отдаём как есть, без локальной таймзоны сервера.
    SQLALCHEMY_ENGINE_OPTIONS = {"pool_pre_ping": True}

    # Сессия «запомнить меня» на 30 дней.
    PERMANENT_SESSION_LIFETIME = timedelta(days=30)
    REMEMBER_COOKIE_DURATION = timedelta(days=30)
    REMEMBER_COOKIE_HTTPONLY = True
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"

    WTF_CSRF_TIME_LIMIT = None  # токен живёт вместе с сессией (офлайн-режим)
    MAX_CONTENT_LENGTH = 16 * 1024 * 1024  # ограничение на JSON-бэкапы

    # Настройки приложения по умолчанию (переопределяются в таблице Setting).
    DEFAULTS = {
        "work_start": "08:00",
        "work_end": "22:00",
        "grid_step": 30,
        "default_lesson_duration": 60,
        "charge_for_cancelled_by_student": False,
        "charge_for_sick": False,
        "low_balance_threshold": 2,
        "currency": "₽",
        "school_name": "Частная школа",
        "teacher_name": "Учитель",
        "timezone": "Europe/Moscow",
    }