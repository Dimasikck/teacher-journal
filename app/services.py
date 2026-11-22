"""Доменная логика: баланс ученика, пересечения, повторяющиеся занятия.

Эти функции — эталон расчётов. Аналогичная логика продублирована в
static/js/store.js (баланс и пересечения считаются на клиенте, чтобы работать офлайн).
Тесты tests/test_balance.py и tests/test_lessons.py проверяют серверную версию.
"""
from datetime import datetime, timedelta

from .models import (
    Attendance, GroupMember, Lesson, Payment, Student, StudentGroup, parse_iso,
)

# Статусы занятий.
PLANNED = "planned"
CONDUCTED = "conducted"
CANCELLED_TEACHER = "cancelled_teacher"
CANCELLED_STUDENT = "cancelled_student"
RESCHEDULED = "rescheduled"

LESSON_STATUSES = (PLANNED, CONDUCTED, CANCELLED_TEACHER, CANCELLED_STUDENT, RESCHEDULED)

# Посещаемость: present | absent | sick.
ATT_STATUSES = ("present", "absent", "sick")


def as_utc(value) -> datetime:
    """Привести значение к naive UTC datetime."""
    if isinstance(value, datetime):
        return value.replace(tzinfo=None) if value.tzinfo is None else value.astimezone(
            __import__("datetime").timezone.utc).replace(tzinfo=None)
    return parse_iso(value)


# ---------------------------------------------------------------------------
# Баланс ученика
# ---------------------------------------------------------------------------

def compute_balance(payments, charges) -> dict:
    """Баланс = оплачено занятий − списано занятий.

    payments  — список dict с ключом lessons_count (не удалённые).
    charges   — список dict занятий, списанных с баланса (charged=True).
    Долг возникает, когда проведённых занятий больше, чем оплачено.
    """
    paid_lessons = sum(int(p.get("lessons_count") or 0) for p in payments)
    paid_amount = sum(float(p.get("amount") or 0) for p in payments)
    # Занятие может иметь несколько строк посещаемости (дубли при синхронизации) —
    # считаем уникальные занятия, чтобы списание не задваивалось.
    conducted = len({c.get("lesson_id") for c in charges})
    remaining = paid_lessons - conducted
    return {
        "paid_lessons": paid_lessons,
        "paid_amount": round(paid_amount, 2),
        "conducted": conducted,
        "remaining": remaining,
        "debt": -remaining if remaining < 0 else 0,
        "ok": remaining > 0,
    }


def student_payments(student_id: str) -> list[dict]:
    """Актуальные (не удалённые) платежи ученика."""
    rows = Payment.query.filter_by(student_id=student_id, deleted=False).all()
    return [p.to_dict() for p in rows]


def student_charges(student_id: str, charges_map: dict | None = None) -> list[dict]:
    """Списанные занятия ученика."""
    rows = Attendance.query.filter_by(student_id=student_id, deleted=False, charged=True).all()
    return [a.to_dict() for a in rows]


def balance_for_student(student_id: str) -> dict:
    return compute_balance(student_payments(student_id), student_charges(student_id))


# ---------------------------------------------------------------------------
# Пересечения занятий
# ---------------------------------------------------------------------------

def find_overlaps(owner_id, start, end, exclude_id=None, ignore_statuses=None) -> list[Lesson]:
    """Найти занятия учителя, пересекающиеся с интервалом [start, end)."""
    start, end = as_utc(start), as_utc(end)
    ignore_statuses = ignore_statuses or (CANCELLED_TEACHER, CANCELLED_STUDENT, RESCHEDULED)
    q = Lesson.query.filter(
        Lesson.owner_id == owner_id,
        Lesson.deleted.is_(False),
        Lesson.start_at < end,
        Lesson.end_at > start,
    )
    if exclude_id:
        q = q.filter(Lesson.id != exclude_id)
    return [l for l in q.all() if l.status not in ignore_statuses]


def has_overlap(owner_id, start, end, exclude_id=None) -> bool:
    return bool(find_overlaps(owner_id, start, end, exclude_id))


# ---------------------------------------------------------------------------
# Повторяющиеся занятия
# ---------------------------------------------------------------------------

def build_series_dates(start_at: datetime, weekdays: list[int], until: datetime | None,
                       count: int | None) -> list[datetime]:
    """Даты повторов: каждую неделю в выбранные дни недели.

    weekdays — номера дней недели (0 = понедельник … 6 = воскресенье).
    until — последняя допустимая дата начала, count — максимум повторов (включая первый).
    Неделя всегда начинается с понедельника.
    """
    start_at = as_utc(start_at)
    if not weekdays:
        weekdays = [start_at.weekday()]
    weekdays = sorted({int(d) for d in weekdays if 0 <= int(d) <= 6})

    limit = 400  # защита от бесконечной генерации
    dates = []
    # Начинаем с понедельника недели первого занятия.
    week_start = start_at - timedelta(days=start_at.weekday())
    guard = 0
    while len(dates) < (count or limit) and guard < 600:
        guard += 1
        for day in weekdays:
            # week_start уже несёт время начала занятия — просто сдвигаем по дням.
            candidate = week_start + timedelta(days=day)
            if candidate < start_at:
                continue
            if until and candidate > as_utc(until):
                return dates
            dates.append(candidate)
            if count and len(dates) >= count:
                return dates
        week_start += timedelta(days=7)
    return dates


def expand_series(lesson_data: dict, weekdays: list[int], until=None, count=None) -> list[dict]:
    """Список payload-словарей для всех занятий серии (у каждого свой id создаёт клиент)."""
    start = as_utc(lesson_data["start_at"])
    end = as_utc(lesson_data["end_at"])
    duration = end - start
    out = []
    for dt in build_series_dates(start, weekdays, until, count):
        item = dict(lesson_data)
        item["start_at"] = dt.isoformat(timespec="microseconds") + "Z"
        item["end_at"] = (dt + duration).isoformat(timespec="microseconds") + "Z"
        out.append(item)
    return out


# ---------------------------------------------------------------------------
# Правила списания
# ---------------------------------------------------------------------------

def charge_rule_for_status(status: str, settings: dict) -> bool:
    """Нужно ли списывать занятие с баланса при переводе в данный статус.

    * conducted                      — всегда списывается;
    * cancelled_student              — по настройке charge_for_cancelled_by_student;
    * cancelled_teacher/rescheduled  — не списывается (занятие не проведено).
    """
    if status == CONDUCTED:
        return True
    if status == CANCELLED_STUDENT:
        return bool(settings.get("charge_for_cancelled_by_student", False))
    return False


def charge_rule_for_attendance(status: str, settings: dict) -> bool:
    """Списание для отметки посещаемости группового занятия.

    «был» и «не был» (прогул) — списывается, «болел» — по настройке charge_for_sick.
    """
    if status == "sick":
        return bool(settings.get("charge_for_sick", False))
    return status in ("present", "absent")


# ---------------------------------------------------------------------------
# Вспомогательные проверки
# ---------------------------------------------------------------------------

def ensure_owner(obj, user_id: int) -> None:
    """Запрет доступа к чужим данным."""
    from werkzeug.exceptions import Forbidden
    if obj is None or obj.owner_id != user_id:
        raise Forbidden("Доступ запрещён")


def validate_payload(entity: str, data: dict) -> list[str]:
    """Базовая серверная валидация. Возвращает список ошибок."""
    errors = []
    if entity == "student":
        if not str(data.get("full_name", "")).strip():
            errors.append("Не указано ФИО ученика")
    elif entity == "group":
        if not str(data.get("name", "")).strip():
            errors.append("Не указано название группы")
    elif entity == "lesson":
        if data.get("type") not in ("individual", "group"):
            errors.append("Неверный тип занятия")
        if data.get("type") == "individual" and not data.get("student_id"):
            errors.append("Не выбран ученик")
        if data.get("type") == "group" and not data.get("group_id"):
            errors.append("Не выбрана группа")
        if not data.get("start_at") or not data.get("end_at"):
            errors.append("Не указано время занятия")
        else:
            try:
                if as_utc(data["end_at"]) <= as_utc(data["start_at"]):
                    errors.append("Время окончания должно быть позже начала")
            except (ValueError, TypeError):
                errors.append("Некорректное время занятия")
        if data.get("status") and data.get("status") not in LESSON_STATUSES:
            errors.append("Неверный статус занятия")
    elif entity == "payment":
        if not data.get("student_id"):
            errors.append("Не выбран ученик")
        if not data.get("paid_at"):
            errors.append("Не указана дата оплаты")
        try:
            if float(data.get("amount", 0)) < 0:
                errors.append("Сумма не может быть отрицательной")
        except (TypeError, ValueError):
            errors.append("Некорректная сумма")
        try:
            if int(data.get("lessons_count", 0)) < 0:
                errors.append("Количество занятий не может быть отрицательным")
        except (TypeError, ValueError):
            errors.append("Некорректное количество занятий")
    elif entity == "group_member":
        if not data.get("student_id") or not data.get("group_id"):
            errors.append("Не указаны ученик и группа")
    elif entity == "attendance":
        if not data.get("lesson_id") or not data.get("student_id"):
            errors.append("Не указаны занятие и ученик")
        if data.get("status") and data.get("status") not in ATT_STATUSES:
            errors.append("Неверный статус посещаемости")
    elif entity == "setting":
        if not data.get("key"):
            errors.append("Не указан ключ настройки")
    return errors


def group_students(group_id: str) -> list[Student]:
    """Состав группы (активные членства)."""
    member_ids = [m.student_id for m in GroupMember.query.filter_by(
        group_id=group_id, deleted=False).all()]
    if not member_ids:
        return []
    return Student.query.filter(Student.id.in_(member_ids), Student.deleted.is_(False)).all()


def student_groups(student_id: str) -> list[StudentGroup]:
    group_ids = [m.group_id for m in GroupMember.query.filter_by(
        student_id=student_id, deleted=False).all()]
    if not group_ids:
        return []
    return StudentGroup.query.filter(
        StudentGroup.id.in_(group_ids), StudentGroup.deleted.is_(False)).all()