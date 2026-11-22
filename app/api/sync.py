"""Синхронизация: POST /api/sync, GET /api/state, GET /api/sync/conflicts.

Клиент (static/js/sync.js) отправляет очередь изменений и получает
изменения других устройств + новый токен. Подробности протокола — в app/sync_engine.py.
"""
from flask import Blueprint, jsonify, request
from flask_login import login_required, current_user

from ..models import ConflictLog
from ..sync_engine import apply_changes, changes_since, current_token, dump_state, sync_response

sync_bp = Blueprint("api_sync", __name__, url_prefix="/api/sync")


@sync_bp.post("")
@sync_bp.post("/")
@login_required
def sync():
    from ..api import get_json
    data = get_json()
    last_token = int(data.get("last_sync_token") or 0)
    changes = data.get("changes") or []
    if not isinstance(changes, list):
        return jsonify({"error": "changes должен быть списком"}), 400
    response = sync_response(current_user.id, last_token, changes)
    return jsonify(response)


@sync_bp.get("/state")
@login_required
def state():
    """Полная выгрузка для первой синхронизации."""
    token = current_token(current_user.id)
    return jsonify({"token": token, "changes": dump_state(current_user.id)})


@sync_bp.get("/since")
@login_required
def since():
    token = int(request.args.get("token") or 0)
    return jsonify({"token": current_token(current_user.id),
                    "changes": changes_since(current_user.id, token)})


@sync_bp.get("/conflicts")
@login_required
def conflicts():
    rows = (ConflictLog.query.filter_by(owner_id=current_user.id)
            .order_by(ConflictLog.id.desc()).limit(50).all())
    return jsonify([{
        "id": r.id, "entity": r.entity, "entity_id": r.entity_id,
        "detail": r.detail, "created_at": r.created_at.isoformat() + "Z",
    } for r in rows])