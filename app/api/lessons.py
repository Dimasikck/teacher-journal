"""CRUD занятий, проверка пересечений, посещаемость и автосписание."""
from flask import jsonify, request
from flask_login import login_required, current_user
from werkzeug.exceptions import BadRequest, NotFound

from . import api_bp, get_json, load_entity, upsert_entity, delete_entity
from ..models import (
    Attendance, GroupMember, Lesson, Student, db, new_id, parse_iso, utcnow,
)
from ..services import (
    charge_rule_for_attendance, charge_rule_for_status, find_overlaps, group_students,
)
from ..settings import get_settings
from ..sync_engine import log_change


@api_bp.get("/lessons")
@login_required
def lessons_list():
    """Список занятий с фильтрами: start, end, student_id, group_id, status."""
    q = Lesson.query.filter_by(owner_id=current_user.id, deleted=False)
    start = request.args.get("start")
    end = request.args.get("end")
    if start:
        q = q.filter(Lesson.start_at >= parse_iso(start))
    if end:
        q = q.filter(Lesson.start_at < parse_iso(end))
    for field in ("student_id", "group_id", "status", "series_id"):
        value = request.args.get(field)
        if value:
            q = q.filter(getattr(Lesson, field) == value)
    rows = q.order_by(Lesson.start_at.asc()).all()
    return jsonify([r.to_dict() for r in rows])


@api_bp.post("/lessons")
@login_required
def lesson_create():
    data = get_json()
    obj = upsert_entity("lesson", data, current_user.id)
    sync_attendance(obj)
    return jsonify(obj.to_dict()), 201


@api_bp.get("/lessons/<lesson_id>")
@login_required
def lesson_get(lesson_id):
    obj = load_entity("lesson", lesson_id, current_user.id)
    data = obj.to_dict()
    data["attendance"] = [a.to_dict() for a in Attendance.query.filter_by(
        lesson_id=obj.id, deleted=False).all()]
    return jsonify(data)


@api_bp.put("/lessons/<lesson_id>")
@login_required
def lesson_update(lesson_id):
    obj = load_entity("lesson", lesson_id, current_user.id)
    obj = upsert_entity("lesson", get_json(), current_user.id, obj)
    sync_attendance(obj)
    return jsonify(obj.to_dict())


@api_bp.delete("/lessons/<lesson_id>")
@login_required
def lesson_delete(lesson_id):
    obj = load_entity("lesson", lesson_id, current_user.id)
    delete_entity("lesson", obj, current_user.id)
    for att in Attendance.query.filter_by(lesson_id=obj.id, deleted=False).all():
        delete_entity("attendance", att, current_user.id)
    return jsonify({"ok": True, "id": lesson_id})


@api_bp.get("/lessons/overlaps")
@login_required
def lessons_overlaps():
    """Проверка пересечений: ?start=...&end=...&exclude_id=..."""
    start = request.args.get("start")
    end = request.args.get("end")
    if not start or not end:
        raise BadRequest("Нужны параметры start и end")
    rows = find_overlaps(current_user.id, start, end, request.args.get("exclude_id"))
    return jsonify([r.to_dict() for r in rows])


@api_bp.post("/lessons/<lesson_id>/attendance")
@login_required
def lesson_attendance(lesson_id):
    """Сохранить посещаемость группового занятия: [{"student_id","status"}]."""
    lesson = load_entity("lesson", lesson_id, current_user.id)
    payload = request.get_json(silent=True) or []
    settings = get_settings(current_user.id)
    for item in payload:
        att = Attendance.query.filter_by(
            lesson_id=lesson.id, student_id=item.get("student_id"), deleted=False).first()
        if att is None:
            att = Attendance(id=new_id(), owner_id=current_user.id,
                             lesson_id=lesson.id, student_id=item.get("student_id"))
            db.session.add(att)
        att.status = item.get("status", "present")
        att.charged = charge_rule_for_attendance(att.status, settings)
        att.version = int(att.version or 1) + 1
        att.updated_at = utcnow()
        log_change(current_user.id, "attendance", att.id, "upsert")
    return jsonify([a.to_dict() for a in Attendance.query.filter_by(
        lesson_id=lesson.id, deleted=False).all()])


def sync_attendance(lesson: Lesson) -> None:
    """Синхронизировать строки посещаемости/списания с текущим статусом занятия.

    Вызывается при каждом изменении занятия. Правила:
      * conducted                      -> списывается у всех, кто отмечен «был»/«не был»;
      * cancelled_student              -> по настройке charge_for_cancelled_by_student;
      * остальные статусы              -> не списывается.
    Для индивидуального занятия создаётся одна строка посещаемости.
    """
    if lesson.deleted:
        return
    settings = get_settings(lesson.owner_id)
    charged = charge_rule_for_status(lesson.status, settings)

    if lesson.type == "individual" and lesson.student_id:
        targets = [(lesson.student_id, "present")]
    elif lesson.type == "group" and lesson.group_id:
        # Состав группы фиксируем на момент проведения занятия.
        targets = [(s.id, "present") for s in group_students(lesson.group_id)]
    else:
        return

    existing = {a.student_id: a for a in Attendance.query.filter_by(
        lesson_id=lesson.id, deleted=False).all()}

    for student_id, default_status in targets:
        att = existing.get(student_id)
        if att is None:
            att = Attendance(id=new_id(), owner_id=lesson.owner_id,
                             lesson_id=lesson.id, student_id=student_id,
                             status=default_status)
            db.session.add(att)
        if lesson.status == "conducted":
            att.charged = charge_rule_for_attendance(att.status, settings)
        else:
            att.charged = charged
        att.updated_at = utcnow()
        log_change(lesson.owner_id, "attendance", att.id, "upsert")