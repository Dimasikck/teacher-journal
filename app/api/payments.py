"""CRUD платежей и списки: фильтры, итоги, должники, низкий баланс."""
from datetime import datetime

from flask import jsonify, request
from flask_login import login_required, current_user
from werkzeug.exceptions import BadRequest

from . import api_bp, get_json, load_entity, upsert_entity, delete_entity
from ..models import Attendance, GroupMember, Lesson, Payment, Student, parse_iso
from ..services import compute_balance
from ..settings import get_settings


@api_bp.get("/payments")
@login_required
def payments_list():
    """Фильтры: student_id, group_id, date_from, date_to, method. Ответ включает итоги."""
    q = Payment.query.filter_by(owner_id=current_user.id, deleted=False)
    student_id = request.args.get("student_id")
    group_id = request.args.get("group_id")
    if group_id:
        member_ids = [m.student_id for m in GroupMember.query.filter_by(
            group_id=group_id, deleted=False).all()]
        q = q.filter(Payment.student_id.in_(member_ids or [""]))
    if student_id:
        q = q.filter(Payment.student_id == student_id)
    date_from = request.args.get("date_from")
    date_to = request.args.get("date_to")
    if date_from:
        q = q.filter(Payment.paid_at >= parse_iso(date_from))
    if date_to:
        q = q.filter(Payment.paid_at <= parse_iso(date_to))
    method = request.args.get("method")
    if method:
        q = q.filter(Payment.method == method)
    rows = q.order_by(Payment.paid_at.desc()).all()
    items = [r.to_dict() for r in rows]
    return jsonify({
        "items": items,
        "totals": {
            "amount": round(sum(float(i["amount"] or 0) for i in items), 2),
            "lessons": sum(int(i["lessons_count"] or 0) for i in items),
            "count": len(items),
        },
    })


@api_bp.post("/payments")
@login_required
def payment_create():
    obj = upsert_entity("payment", get_json(), current_user.id)
    return jsonify(obj.to_dict()), 201


@api_bp.get("/payments/<payment_id>")
@login_required
def payment_get(payment_id):
    return jsonify(load_entity("payment", payment_id, current_user.id).to_dict())


@api_bp.put("/payments/<payment_id>")
@login_required
def payment_update(payment_id):
    obj = load_entity("payment", payment_id, current_user.id)
    obj = upsert_entity("payment", get_json(), current_user.id, obj)
    return jsonify(obj.to_dict())


@api_bp.delete("/payments/<payment_id>")
@login_required
def payment_delete(payment_id):
    """Мягкое удаление платежа (с подтверждением на клиенте)."""
    obj = load_entity("payment", payment_id, current_user.id)
    delete_entity("payment", obj, current_user.id)
    return jsonify({"ok": True, "id": payment_id})


@api_bp.get("/students/<student_id>/balance-sheet")
@login_required
def balance_sheet(student_id: str):
    """Полная карточка баланса: платежи, списанные занятия, баланс."""
    load_entity("student", student_id, current_user.id)
    payments = [p.to_dict() for p in Payment.query.filter_by(
        student_id=student_id, deleted=False).all()]
    charges = [a.to_dict() for a in Attendance.query.filter_by(
        student_id=student_id, deleted=False, charged=True).all()]
    return jsonify({
        "student_id": student_id,
        "payments": payments,
        "charges": charges,
        "balance": compute_balance(payments, charges),
    })


@api_bp.get("/reports/debtors")
@login_required
def debtors():
    """Должники и ученики с остатком ≤ порога (настраивается)."""
    settings = get_settings(current_user.id)
    threshold = int(settings.get("low_balance_threshold", 2))
    out = []
    for student in Student.query.filter_by(owner_id=current_user.id, deleted=False).all():
        payments = [p.to_dict() for p in Payment.query.filter_by(
            student_id=student.id, deleted=False).all()]
        charges = [a.to_dict() for a in Attendance.query.filter_by(
            student_id=student.id, deleted=False, charged=True).all()]
        balance = compute_balance(payments, charges)
        if balance["debt"] > 0 or balance["remaining"] <= threshold:
            item = student.to_dict()
            item["balance"] = balance
            out.append(item)
    out.sort(key=lambda s: (s["balance"]["debt"] == 0, s["balance"]["remaining"]))
    return jsonify({"threshold": threshold, "items": out})