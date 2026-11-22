"""CRUD групп и состава групп."""
from flask import jsonify, request
from flask_login import login_required, current_user
from werkzeug.exceptions import NotFound

from . import api_bp, get_json, load_entity, upsert_entity, delete_entity
from ..models import GroupMember, Student, StudentGroup, db, new_id, utcnow
from ..sync_engine import log_change


@api_bp.get("/groups")
@login_required
def groups_list():
    rows = StudentGroup.query.filter_by(owner_id=current_user.id, deleted=False).order_by(
        StudentGroup.name).all()
    out = []
    for r in rows:
        item = r.to_dict()
        item["students_count"] = GroupMember.query.filter_by(
            group_id=r.id, deleted=False).count()
        out.append(item)
    return jsonify(out)


@api_bp.post("/groups")
@login_required
def group_create():
    obj = upsert_entity("group", get_json(), current_user.id)
    return jsonify(obj.to_dict()), 201


@api_bp.get("/groups/<group_id>")
@login_required
def group_get(group_id):
    obj = load_entity("group", group_id, current_user.id)
    data = obj.to_dict()
    data["students"] = [s.to_dict() for s in _members(obj.id)]
    return jsonify(data)


@api_bp.put("/groups/<group_id>")
@login_required
def group_update(group_id):
    obj = load_entity("group", group_id, current_user.id)
    obj = upsert_entity("group", get_json(), current_user.id, obj)
    return jsonify(obj.to_dict())


@api_bp.delete("/groups/<group_id>")
@login_required
def group_delete(group_id):
    obj = load_entity("group", group_id, current_user.id)
    delete_entity("group", obj, current_user.id)
    return jsonify({"ok": True, "id": group_id})


def _members(group_id: str):
    ids = [m.student_id for m in GroupMember.query.filter_by(
        group_id=group_id, deleted=False).all()]
    if not ids:
        return []
    return Student.query.filter(Student.id.in_(ids), Student.deleted.is_(False),
                                Student.owner_id == current_user.id).order_by(
        Student.full_name).all()


@api_bp.get("/groups/<group_id>/members")
@login_required
def group_members(group_id):
    load_entity("group", group_id, current_user.id)
    return jsonify([s.to_dict() for s in _members(group_id)])


@api_bp.post("/groups/<group_id>/members")
@login_required
def group_member_add(group_id):
    load_entity("group", group_id, current_user.id)
    data = get_json()
    student_id = str(data.get("student_id") or "")
    if not student_id:
        return jsonify({"error": "Не указан ученик"}), 400
    # Множественный выбор: принимаем и список student_ids.
    student_ids = data.get("student_ids") or [student_id]
    added = []
    for sid in student_ids:
        existing = GroupMember.query.filter_by(
            group_id=group_id, student_id=sid, deleted=False).first()
        if existing:
            continue
        # Повторное добавление ранее удалённого — воскрешаем запись.
        tomb = GroupMember.query.filter_by(group_id=group_id, student_id=sid).first()
        if tomb:
            tomb.deleted = False
            tomb.version = int(tomb.version or 1) + 1
            tomb.updated_at = utcnow()
            member = tomb
        else:
            member = GroupMember(id=new_id(), owner_id=current_user.id,
                                 group_id=group_id, student_id=sid)
            db.session.add(member)
        log_change(current_user.id, "group_member", member.id, "upsert")
        added.append(member.id)
    return jsonify({"added": added}), 201


@api_bp.delete("/groups/<group_id>/members/<student_id>")
@login_required
def group_member_remove(group_id, student_id):
    load_entity("group", group_id, current_user.id)
    member = GroupMember.query.filter_by(
        group_id=group_id, student_id=student_id, deleted=False).first()
    if member is None:
        raise NotFound("Ученик не состоит в группе")
    delete_entity("group_member", member, current_user.id)
    return jsonify({"ok": True})