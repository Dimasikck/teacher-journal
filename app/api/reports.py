"""Отчёты для печати и выгрузки: PDF, CSV, XLSX, текст для родителей.

Офлайн-версии (печать через браузер и CSV) формирует клиент — static/js/reports.js.
Здесь серверные форматы: PDF и XLSX требуют сети.
"""
from datetime import datetime

from flask import Response, jsonify, request
from flask_login import login_required, current_user
from werkzeug.exceptions import BadRequest, NotFound

from . import api_bp
from ..models import (
    Attendance, GroupMember, Lesson, Payment, Student, StudentGroup, parse_iso,
)
from ..report_export import csv_bytes, xlsx_bytes
from ..report_pdf import payments_summary_pdf, schedule_pdf, student_report_pdf
from ..services import compute_balance
from ..settings import get_settings

STATUS_RU = {
    "planned": "запланировано",
    "conducted": "проведено",
    "cancelled_teacher": "отменено учителем",
    "cancelled_student": "отменено учеником",
    "rescheduled": "перенесено",
}
METHOD_RU = {"cash": "наличные", "transfer": "перевод", "card": "карта"}
TYPE_RU = {"individual": "индивидуальное", "group": "групповое"}


def _download(content: bytes, filename: str, mime: str) -> Response:
    return Response(
        content, mimetype=mime,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _names(user_id: int) -> tuple[dict, dict]:
    students = {s.id: s.full_name for s in Student.query.filter_by(
        owner_id=user_id, deleted=False).all()}
    groups = {g.id: g.name for g in StudentGroup.query.filter_by(
        owner_id=user_id, deleted=False).all()}
    return students, groups


def _period() -> tuple[datetime, datetime]:
    now = datetime.utcnow()
    date_from = request.args.get("date_from")
    date_to = request.args.get("date_to")
    start = parse_iso(date_from) if date_from else now.replace(day=1, hour=0, minute=0,
                                                               second=0, microsecond=0)
    end = parse_iso(date_to) if date_to else now
    if start and end and end < start:
        raise BadRequest("Дата окончания раньше даты начала")
    return start, end


def _lesson_rows(user_id: int) -> list[dict]:
    """Строки расписания за период с учётом фильтров."""
    student_names, group_names = _names(user_id)
    start, end = _period()
    q = Lesson.query.filter_by(owner_id=user_id, deleted=False)
    if start:
        q = q.filter(Lesson.start_at >= start)
    if end:
        q = q.filter(Lesson.start_at < end)
    if request.args.get("student_id"):
        q = q.filter(Lesson.student_id == request.args.get("student_id"))
    if request.args.get("group_id"):
        q = q.filter(Lesson.group_id == request.args.get("group_id"))

    rows = []
    for lesson in q.order_by(Lesson.start_at.asc()).all():
        title = (student_names.get(lesson.student_id, "") if lesson.type == "individual"
                 else group_names.get(lesson.group_id, "Группа"))
        rows.append({
            "date": lesson.start_at.strftime("%d.%m.%Y"),
            "time": f'{lesson.start_at.strftime("%H:%M")}–{lesson.end_at.strftime("%H:%M")}',
            "type": TYPE_RU.get(lesson.type, lesson.type),
            "title": title,
            "subject": lesson.subject or "",
            "status": STATUS_RU.get(lesson.status, lesson.status),
            "place": lesson.location or "",
            "start_at": lesson.start_at,
            "end_at": lesson.end_at,
        })
    return rows


@api_bp.get("/reports/schedule.pdf")
@login_required
def schedule_pdf_report():
    rows = _lesson_rows(current_user.id)
    settings = get_settings(current_user.id)
    meta = _meta(settings, "Расписание занятий")
    content = schedule_pdf(rows, meta, landscape_mode=request.args.get("orientation") != "portrait")
    return _download(content, "schedule.pdf", "application/pdf")


@api_bp.get("/reports/schedule.csv")
@login_required
def schedule_csv():
    rows = _lesson_rows(current_user.id)
    headers = ["Дата", "Время", "Тип", "Ученик / группа", "Тема", "Статус", "Место"]
    body = [[r["date"], r["time"], r["type"], r["title"], r["subject"], r["status"], r["place"]]
            for r in rows]
    return _download(csv_bytes(headers, body), "schedule.csv", "text/csv; charset=utf-8")


@api_bp.get("/reports/schedule.xlsx")
@login_required
def schedule_xlsx():
    rows = _lesson_rows(current_user.id)
    headers = ["Дата", "Время", "Тип", "Ученик / группа", "Тема", "Статус", "Место"]
    body = [[r["date"], r["time"], r["type"], r["title"], r["subject"], r["status"], r["place"]]
            for r in rows]
    return _download(xlsx_bytes(headers, body, "Расписание"),
                     "schedule.xlsx",
                     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ---------------------------------------------------------------------------
# Статистика оплат
# ---------------------------------------------------------------------------

def _payment_stats(user_id: int, student_id: str | None = None) -> list[dict]:
    student_names, _ = _names(user_id)
    start, end = _period()
    students = Student.query.filter_by(owner_id=user_id, deleted=False)
    if student_id:
        students = students.filter(Student.id == student_id)
    out = []
    for student in students.order_by(Student.full_name).all():
        pq = Payment.query.filter_by(student_id=student.id, deleted=False)
        if start:
            pq = pq.filter(Payment.paid_at >= start)
        if end:
            pq = pq.filter(Payment.paid_at <= end)
        payments = [p.to_dict() for p in pq.all()]
        # Баланс считается накопительно по всем списаниям, оплаты — за период.
        all_payments = [p.to_dict() for p in Payment.query.filter_by(
            student_id=student.id, deleted=False).all()]
        charges = [a.to_dict() for a in Attendance.query.filter_by(
            student_id=student.id, deleted=False, charged=True).all()]
        balance = compute_balance(all_payments, charges)
        out.append({
            "student": student.full_name,
            "student_id": student.id,
            "paid_lessons": balance["paid_lessons"],
            "conducted": balance["conducted"],
            "remaining": balance["remaining"],
            "debt": balance["debt"],
            "amount": round(sum(float(p.get("amount") or 0) for p in payments), 2),
        })
    return out


@api_bp.get("/reports/payments.pdf")
@login_required
def payments_pdf_report():
    settings = get_settings(current_user.id)
    rows = _payment_stats(current_user.id, request.args.get("student_id"))
    content = payments_summary_pdf(rows, _meta(settings, "Статистика оплат"))
    return _download(content, "payments.pdf", "application/pdf")


@api_bp.get("/reports/payments.csv")
@login_required
def payments_csv():
    rows = _payment_stats(current_user.id, request.args.get("student_id"))
    headers = ["Ученик", "Оплачено занятий", "Проведено", "Остаток", "Долг", "Сумма оплат"]
    body = [[r["student"], r["paid_lessons"], r["conducted"], r["remaining"], r["debt"],
             r["amount"]] for r in rows]
    return _download(csv_bytes(headers, body), "payments.csv", "text/csv; charset=utf-8")


@api_bp.get("/reports/payments.xlsx")
@login_required
def payments_xlsx():
    rows = _payment_stats(current_user.id, request.args.get("student_id"))
    headers = ["Ученик", "Оплачено занятий", "Проведено", "Остаток", "Долг", "Сумма оплат"]
    body = [[r["student"], r["paid_lessons"], r["conducted"], r["remaining"], r["debt"],
             r["amount"]] for r in rows]
    return _download(xlsx_bytes(headers, body, "Оплаты"), "payments.xlsx",
                     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ---------------------------------------------------------------------------
# Отчёт для родителей / детальный отчёт по ученику
# ---------------------------------------------------------------------------

def _parent_data(student_id: str):
    student = Student.query.filter_by(id=student_id, owner_id=current_user.id,
                                      deleted=False).first()
    if student is None:
        raise NotFound("Ученик не найден")
    start, end = _period()
    pq = Payment.query.filter_by(student_id=student_id, deleted=False)
    if start:
        pq = pq.filter(Payment.paid_at >= start)
    if end:
        pq = pq.filter(Payment.paid_at <= end)
    payments = sorted([p.to_dict() for p in pq.all()], key=lambda p: p["paid_at"])
    lq = (Attendance.query.filter_by(student_id=student_id, deleted=False, charged=True)
          .join(Lesson, Lesson.id == Attendance.lesson_id))
    lessons = []
    for att in lq.all():
        lesson = Lesson.query.filter_by(id=att.lesson_id, deleted=False).first()
        if lesson is None:
            continue
        if start and lesson.start_at < start:
            continue
        if end and lesson.start_at >= end:
            continue
        item = lesson.to_dict()
        item["charged"] = bool(att.charged)
        lessons.append(item)
    lessons.sort(key=lambda l: l["start_at"])
    balance = compute_balance([p.to_dict() for p in Payment.query.filter_by(
        student_id=student_id, deleted=False).all()],
        [a.to_dict() for a in Attendance.query.filter_by(
            student_id=student_id, deleted=False, charged=True).all()])
    return student, payments, lessons, balance


@api_bp.get("/reports/parent/<student_id>.pdf")
@login_required
def parent_pdf(student_id):
    settings = get_settings(current_user.id)
    student, payments, lessons, balance = _parent_data(student_id)
    meta = _meta(settings, "Отчёт для родителей")
    content = student_report_pdf(student.to_dict(), payments, lessons, balance, meta)
    return _download(content, f"report-{student_id[:8]}.pdf", "application/pdf")


@api_bp.get("/reports/student/<student_id>.pdf")
@login_required
def student_pdf(student_id):
    settings = get_settings(current_user.id)
    student, payments, lessons, balance = _parent_data(student_id)
    meta = _meta(settings, "Отчёт по ученику")
    content = student_report_pdf(student.to_dict(), payments, lessons, balance, meta)
    return _download(content, f"student-{student_id[:8]}.pdf", "application/pdf")


@api_bp.get("/reports/parent/<student_id>.txt")
@login_required
def parent_text(student_id):
    """Текст отчёта для копирования в мессенджер / отправки по e-mail."""
    settings = get_settings(current_user.id)
    student, payments, lessons, balance = _parent_data(student_id)
    currency = settings.get("currency", "₽")
    lines = [
        f'Отчёт по ученику: {student.full_name}',
        f'Период: {request.args.get("date_from", "—")} — {request.args.get("date_to", "—")}',
        "",
        "Оплаты:",
    ]
    if payments:
        for p in payments:
            lines.append(f'  {p["paid_at"][:10].split("-")[::-1][0]}.'
                         f'{p["paid_at"][:10].split("-")[::-1][1]}.'
                         f'{p["paid_at"][:10].split("-")[::-1][2]} — '
                         f'{p["amount"]} {currency}, {p["lessons_count"]} зан. '
                         f'({METHOD_RU.get(p["method"], p["method"])})')
    else:
        lines.append("  нет оплат за период")
    lines += ["", "Проведённые занятия:"]
    if lessons:
        for l in lessons:
            lines.append(f'  {l["start_at"][:10].split("-")[::-1][0]}.'
                         f'{l["start_at"][:10].split("-")[::-1][1]}.'
                         f'{l["start_at"][:10].split("-")[::-1][2]} '
                         f'{l["start_at"][11:16]} — {l.get("subject") or "занятие"}')
    else:
        lines.append("  нет занятий за период")
    lines += [
        "",
        f'Оплачено занятий: {balance["paid_lessons"]}',
        f'Проведено: {balance["conducted"]}',
        f'Осталось оплаченных: {balance["remaining"]}',
    ]
    if balance["debt"]:
        lines.append(f'Задолженность: {balance["debt"]} зан.')
    lines += ["", f'{settings.get("teacher_name", "")}, {settings.get("school_name", "")}']
    return Response("\n".join(lines), mimetype="text/plain; charset=utf-8")


def _meta(settings: dict, title: str) -> dict:
    now = datetime.now().strftime("%d.%m.%Y %H:%M")
    currency = settings.get("currency", "₽")
    return {
        "title": title,
        "subtitle": (f'{settings.get("school_name", "")} · '
                     f'{settings.get("teacher_name", "")} · '
                     f'сформировано {now}'),
        "footer": f'{settings.get("school_name", "")} · {settings.get("teacher_name", "")}',
        "currency": currency,
    }