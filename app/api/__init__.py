"""REST JSON API (Blueprint `api`, префикс /api).

Клиентское приложение ходит в API через очередь синхронизации,
но прямые CRUD-эндпоинты нужны для интеграций, тестов и отладки.
Все маршруты защищены CSRF (заголовок X-CSRFToken) и проверкой владельца.
"""
import json

from flask import Blueprint, jsonify, request
from flask_login import login_required, current_user
from werkzeug.exceptions import BadRequest, NotFound

from ..models import (
    ENTITIES, GroupMember, Lesson, Payment, Student, StudentGroup, db, new_id, parse_iso, utcnow,
)
from .. import services
from ..sync_engine import log_change

api_bp = Blueprint("api", __name__, url_prefix="/api")


def get_json() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise BadRequest("Ожидается JSON-объект")
    return data


def load_entity(entity: str, entity_id: str, user_id: int):
    """Загрузить сущность текущего пользователя (или 404)."""
    model = ENTITIES[entity]
    obj = model.query.filter_by(id=entity_id).first()
    if obj is None or obj.owner_id != user_id or obj.deleted:
        raise NotFound("Запись не найдена")
    return obj


def upsert_entity(entity: str, data: dict, user_id: int, obj=None):
    """Создать/обновить сущность с инкрементом версии и записью в журнал синхронизации."""
    errors = services.validate_payload(entity, data)
    if errors:
        raise BadRequest("; ".join(errors))
    model = ENTITIES[entity]
    is_new = obj is None
    if is_new:
        obj = model(id=data.get("id") or new_id(), owner_id=user_id)
        obj.created_at = utcnow()
    obj.apply_dict(data)
    obj.owner_id = user_id
    obj.deleted = bool(data.get("deleted", False))
    obj.version = int(obj.version or 1) + (0 if is_new else 1)
    if is_new:
        obj.version = max(1, int(data.get("version") or 1))
    obj.updated_at = utcnow()
    if is_new:
        db.session.add(obj)
    log_change(user_id, entity, obj.id, "delete" if obj.deleted else "upsert")
    return obj


def delete_entity(entity: str, obj, user_id: int) -> None:
    """Мягкое удаление (tombstone) — удаление должно разъехаться по устройствам."""
    obj.deleted = True
    obj.version = int(obj.version or 1) + 1
    obj.updated_at = utcnow()
    log_change(user_id, entity, obj.id, "delete")


@api_bp.get("/health")
def health():
    return jsonify({"status": "ok", "server_time": utcnow().isoformat() + "Z"})


@api_bp.get("/settings")
@login_required
def settings_get():
    from ..settings import get_settings
    return jsonify(get_settings(current_user.id))


@api_bp.put("/settings")
@login_required
def settings_put():
    from ..settings import save_settings, get_settings
    save_settings(current_user.id, get_json())
    return jsonify(get_settings(current_user.id))


@api_bp.get("/me")
@login_required
def me():
    return jsonify({
        "id": current_user.id,
        "username": current_user.username,
        "teacher_name": current_user.teacher_name,
        "school_name": current_user.school_name,
    })


# Импорт подмодулей в конце модуля (иначе циклический импорт) —
# они добавляют маршруты в api_bp / sync_bp.
from . import students, groups, lessons, payments, reports  # noqa: E402,F401