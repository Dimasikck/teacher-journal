"""Движок синхронизации на сервере.

Протокол POST /api/sync:
  запрос:  { "last_sync_token": N, "changes": [ {entity, op, id, payload, version, updated_at}, ... ] }
  ответ:   { "token": M, "applied": [...], "conflicts": [...], "changes": [...] }

Гарантии:
  * применяется транзакционно (один commit на запрос);
  * идемпотентно по UUID: повторная отправка того же изменения ничего не дублирует;
  * LWW: сравнивается пара (version, updated_at) — «последнее изменение побеждает»;
  * удаление мягкое (tombstone), чтобы долететь до всех устройств;
  * платёж, созданный офлайн, сохраняется всегда (create по новому UUID);
  * проигравшие изменения пишутся в журнал конфликтов и возвращаются клиенту.
"""
from datetime import datetime

from .models import (
    ENTITIES, ConflictLog, SyncLog, db, parse_iso, utcnow, iso,
)
from .services import validate_payload


def log_change(owner_id: int, entity: str, entity_id: str, op: str = "upsert") -> None:
    """Записать изменение в журнал — он является источником токена синхронизации."""
    db.session.add(SyncLog(owner_id=owner_id, entity=entity, entity_id=entity_id, op=op))


def current_token(user_id: int) -> int:
    row = db.session.query(db.func.max(SyncLog.id)).filter(SyncLog.owner_id == user_id).scalar()
    return int(row or 0)


def _entity_state(user_id: int, entity: str, entity_id: str) -> dict | None:
    model = ENTITIES[entity]
    obj = model.query.filter_by(id=entity_id, owner_id=user_id).first()
    if obj is None:
        return None
    # Ключ entity нужен клиенту, чтобы положить запись в нужный реестр IndexedDB.
    return {"entity": entity, **obj.to_dict()}


def changes_since(user_id: int, token: int) -> list[dict]:
    """Текущее состояние всех записей, изменившихся после токена (включая tombstones)."""
    logs = (SyncLog.query
            .filter(SyncLog.owner_id == user_id, SyncLog.id > int(token or 0))
            .order_by(SyncLog.id.asc())
            .all())
    seen: dict[tuple, dict] = {}
    for entry in logs:
        state = _entity_state(user_id, entry.entity, entry.entity_id)
        if state is not None:
            seen[(entry.entity, entry.entity_id)] = state
    return list(seen.values())


def dump_state(user_id: int) -> list[dict]:
    """Полная выгрузка для первой синхронизации (включая недавние удаления)."""
    out = []
    for name, model in ENTITIES.items():
        rows = model.query.filter_by(owner_id=user_id).all()
        out.extend({"entity": name, **r.to_dict()} for r in rows)
    return out


def apply_changes(user_id: int, changes: list[dict]) -> tuple[list[dict], list[dict], list[str]]:
    """Применить пачку изменений клиента.

    Возвращает (applied_payloads, conflicts, errors).
    """
    applied: list[dict] = []
    conflicts: list[dict] = []
    errors: list[str] = []
    pending_lessons: list = []

    for change in changes or []:
        entity = change.get("entity")
        op = (change.get("op") or "upsert").lower()
        entity_id = str(change.get("id") or "").strip()
        payload = change.get("payload") or {}
        in_version = int(change.get("version") or 1)
        in_updated = parse_iso(change.get("updated_at")) or utcnow()

        if entity not in ENTITIES:
            errors.append(f"Неизвестная сущность: {entity}")
            continue
        if not entity_id:
            errors.append(f"У сущности {entity} нет id")
            continue
        if op not in ("upsert", "delete", "create", "update"):
            errors.append(f"Неизвестная операция: {op}")
            continue
        op = "delete" if op == "delete" else "upsert"

        # Серверная валидация: некорректные данные не применяются.
        if op == "upsert":
            payload_errors = validate_payload(entity, payload)
            if payload_errors:
                errors.extend(f"{entity}/{entity_id}: {message}" for message in payload_errors)
                continue

        model = ENTITIES[entity]
        obj = model.query.filter_by(id=entity_id).first()
        if obj is not None and obj.owner_id != user_id:
            errors.append(f"Чужая запись: {entity}/{entity_id}")
            continue

        if obj is None:
            if op == "delete":
                # Удаление неизвестной записи — фиксируем tombstone, чтобы не «воскресла».
                obj = model(id=entity_id, owner_id=user_id)
                obj.deleted = True
                obj.version = in_version
                obj.updated_at = in_updated
                db.session.add(obj)
                log_change(user_id, entity, entity_id, "delete")
                applied.append({"entity": entity, "id": entity_id, "op": "delete"})
                continue

            # Создание: платёж и любая новая запись с клиентским UUID сохраняются всегда.
            obj = model(id=entity_id, owner_id=user_id)
            obj.apply_dict(payload)
            obj.deleted = False
            obj.version = max(1, in_version)
            obj.updated_at = in_updated
            obj.created_at = parse_iso(change.get("created_at")) or in_updated
            db.session.add(obj)
            log_change(user_id, entity, entity_id, "upsert")
            if entity == "lesson":
                pending_lessons.append(obj)
            elif entity == "attendance":
                _dedupe_attendance(obj)
            applied.append({"entity": entity, "id": entity_id, "op": "upsert"})
            continue

        # Существующая запись: LWW по паре (version, updated_at).
        server_key = (int(obj.version or 1), obj.updated_at or utcnow())
        client_key = (in_version, in_updated)
        if client_key < server_key:
            conflicts.append({
                "entity": entity,
                "id": entity_id,
                "reason": "server_newer",
                "server": obj.to_dict(),
            })
            db.session.add(ConflictLog(owner_id=user_id, entity=entity, entity_id=entity_id,
                                       detail="клиент отклонён: на сервере новее"))
            continue

        if op == "delete":
            obj.deleted = True
        else:
            obj.apply_dict(payload)
            if "deleted" in payload:
                obj.deleted = bool(payload.get("deleted"))
        obj.version = max(int(obj.version or 1), in_version)
        if client_key == server_key:
            # Идемпотентный повтор того же изменения — версию не двигаем, содержимое то же.
            applied.append({"entity": entity, "id": entity_id, "op": "upsert", "noop": True})
            continue
        obj.updated_at = utcnow()  # серверное время — окончательный арбитр
        log_change(user_id, entity, entity_id, "delete" if obj.deleted else "upsert")
        if entity == "lesson":
            pending_lessons.append(obj)
        elif entity == "attendance":
            _dedupe_attendance(obj)
        applied.append({"entity": entity, "id": entity_id, "op": "upsert"})

    # Посещаемость и автосписание считаём после применения всей пачки:
    # клиент мог прислать строки посещаемости вместе с занятием — они уже
    # видны в базе, и дублей не возникает.
    for lesson in pending_lessons:
        _after_entity_change("lesson", lesson)

    return applied, conflicts, errors


def _dedupe_attendance(att) -> None:
    """Одна строка посещаемости на пару (занятие, ученик).

    Если клиент прислал свою строку, а сервер уже создал такую же,
    оставляем более новую (LWW), старую помечаем удалённой — иначе
    списание могло бы задвоиться.
    """
    from .models import Attendance

    others = (Attendance.query
              .filter_by(lesson_id=att.lesson_id, student_id=att.student_id, deleted=False)
              .filter(Attendance.id != att.id)
              .all())
    for other in others:
        other_key = (int(other.version or 1), other.updated_at or utcnow())
        att_key = (int(att.version or 1), att.updated_at or utcnow())
        loser = other if att_key >= other_key else att
        loser.deleted = True
        loser.version = int(loser.version or 1) + 1
        loser.updated_at = utcnow()
        log_change(loser.owner_id, "attendance", loser.id, "delete")


def _after_entity_change(entity: str, obj) -> None:
    """Действия после применения изменения.

    Для занятий — синхронизация посещаемости и автосписание с баланса:
    статус «проведено» списывает занятие у каждого ученика, даже если клиент
    прислал только само занятие (например, из внешней интеграции).
    При удалении занятия — мягкое удаление его строк посещаемости.
    """
    if entity != "lesson":
        return
    from .api.lessons import sync_attendance
    from .models import Attendance

    if obj.deleted:
        for att in Attendance.query.filter_by(lesson_id=obj.id, deleted=False).all():
            att.deleted = True
            att.version = int(att.version or 1) + 1
            att.updated_at = utcnow()
            log_change(obj.owner_id, "attendance", att.id, "delete")
        return
    sync_attendance(obj)


def sync_response(user_id: int, last_token: int, changes: list[dict]) -> dict:
    """Полный ответ /api/sync: применить входящие изменения и отдать изменения других устройств."""
    # Сначала фиксируем, что было до применения — чтобы вернуть и входящие записи
    # (клиент мог получить их от другого устройства в изменённом виде).
    applied, conflicts, errors = apply_changes(user_id, changes)
    outgoing = changes_since(user_id, last_token)
    return {
        "token": current_token(user_id),
        "applied": applied,
        "conflicts": conflicts,
        "errors": errors,
        "changes": outgoing,
        "server_time": iso(utcnow()),
    }