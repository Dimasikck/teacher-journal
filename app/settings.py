"""Настройки учителя: слияние значений по умолчанию и таблицы Setting."""
import json

from config import Config
from .models import Setting, User, db


def get_settings(user_id: int) -> dict:
    settings = dict(Config.DEFAULTS)
    user = db.session.get(User, user_id) if user_id else None
    if user:
        if user.teacher_name:
            settings["teacher_name"] = user.teacher_name
        if user.school_name:
            settings["school_name"] = user.school_name
    for row in Setting.query.filter_by(owner_id=user_id, deleted=False).all():
        try:
            settings[row.key] = json.loads(row.value) if row.value != "" else ""
        except (ValueError, TypeError):
            settings[row.key] = row.value
    return settings


def save_settings(user_id: int, values: dict) -> dict:
    """Сохранить пачку настроек (используется в API и при импорте бэкапа)."""
    from .models import db
    from .sync_engine import log_change
    import uuid

    for key, value in (values or {}).items():
        if key not in Config.DEFAULTS:
            continue
        row = Setting.query.filter_by(owner_id=user_id, key=key, deleted=False).first()
        payload = json.dumps(value, ensure_ascii=False)
        if row is None:
            row = Setting(id=str(uuid.uuid4()), owner_id=user_id, key=key, value=payload)
            db.session.add(row)
        else:
            row.value = payload
            row.version = int(row.version or 1) + 1
        log_change(user_id, "setting", row.id, "upsert")
    return get_settings(user_id)