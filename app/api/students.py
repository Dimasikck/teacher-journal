"""CRUD учеников."""
from flask import jsonify, request
from flask_login import login_required, current_user

from . import api_bp, get_json, load_entity, upsert_entity, delete_entity
from ..models import Student


@api_bp.get("/students")
@login_required
def students_list():
    rows = Student.query.filter_by(owner_id=current_user.id, deleted=False).order_by(
        Student.full_name).all()
    return jsonify([r.to_dict() for r in rows])


@api_bp.post("/students")
@login_required
def student_create():
    obj = upsert_entity("student", get_json(), current_user.id)
    return jsonify(obj.to_dict()), 201


@api_bp.get("/students/<student_id>")
@login_required
def student_get(student_id):
    return jsonify(load_entity("student", student_id, current_user.id).to_dict())


@api_bp.put("/students/<student_id>")
@login_required
def student_update(student_id):
    obj = load_entity("student", student_id, current_user.id)
    obj = upsert_entity("student", get_json(), current_user.id, obj)
    return jsonify(obj.to_dict())


@api_bp.delete("/students/<student_id>")
@login_required
def student_delete(student_id):
    obj = load_entity("student", student_id, current_user.id)
    delete_entity("student", obj, current_user.id)
    return jsonify({"ok": True, "id": student_id})


@api_bp.get("/students/<student_id>/balance")
@login_required
def student_balance(student_id):
    load_entity("student", student_id, current_user.id)
    return jsonify(services_balance(student_id))


def services_balance(student_id: str):
    from ..services import balance_for_student
    return balance_for_student(student_id)