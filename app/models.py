"""Модели данных.

Правила, одинаковые для всех синхронизируемых сущностей:
* `id` — UUID, создаётся на клиенте (офлайн-созданные записи не конфликтуют);
* `owner_id` — изоляция данных учителя;
* `created_at` / `updated_at` — время в UTC;
* `version` — растёт с каждым изменением (разрешение конфликтов LWW);
* `deleted` — мягкое удаление (tombstone), чтобы удаление разъехалось по устройствам.
"""
import uuid
from datetime import datetime, timezone

from flask_sqlalchemy import SQLAlchemy
from flask_login import UserMixin
from werkzeug.security import generate_password_hash, check_password_hash

db = SQLAlchemy()


def utcnow() -> datetime:
    """Текущий момент в UTC (naive — как хранится в БД)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def new_id() -> str:
    return str(uuid.uuid4())


class User(UserMixin, db.Model):
    __tablename__ = "user"

    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(64), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(256), nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow)

    # Профиль для шапки отчётов и настроек.
    teacher_name = db.Column(db.String(128), default="")
    school_name = db.Column(db.String(128), default="")

    def set_password(self, password: str) -> None:
        self.password_hash = generate_password_hash(password)

    def check_password(self, password: str) -> bool:
        return check_password_hash(self.password_hash, password)


class SyncMixin:
    """Общий набор колонок для синхронизируемых таблиц."""

    id = db.Column(db.String(36), primary_key=True, default=new_id)
    owner_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False, index=True)
    created_at = db.Column(db.DateTime, default=utcnow)
    updated_at = db.Column(db.DateTime, default=utcnow, index=True)
    version = db.Column(db.Integer, default=1, nullable=False)
    deleted = db.Column(db.Boolean, default=False, nullable=False)

    SYNC_FIELDS: tuple = ()

    def to_dict(self) -> dict:
        """Словарь для JSON API / синхронизации (даты — ISO UTC с Z)."""
        data = {
            "id": self.id,
            "owner_id": self.owner_id,
            "created_at": iso(self.created_at),
            "updated_at": iso(self.updated_at),
            "version": self.version,
            "deleted": bool(self.deleted),
        }
        for field in self.SYNC_FIELDS:
            value = getattr(self, field)
            if isinstance(value, datetime):
                value = iso(value)
            data[field] = value
        return data

    def apply_dict(self, data: dict) -> None:
        """Применить поля из синхронизируемого payload (только SYNC_FIELDS)."""
        for field in self.SYNC_FIELDS:
            if field not in data:
                continue
            value = data[field]
            column = self.__table__.columns[field]
            if isinstance(column.type, db.DateTime) and isinstance(value, str):
                value = parse_iso(value)
            elif isinstance(column.type, db.Boolean):
                value = bool(value)
            elif isinstance(column.type, db.Integer):
                value = int(value or 0)
            elif isinstance(column.type, db.Float):
                value = float(value or 0)
            elif isinstance(column.type, db.Numeric):
                value = float(value or 0)
            setattr(self, field, value)


def iso(dt) -> str | None:
    """datetime -> 'YYYY-MM-DDTHH:MM:SS.ffffffZ' (UTC)."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt.isoformat(timespec="microseconds") + "Z"


def parse_iso(value) -> datetime | None:
    """ISO-строка (с Z или смещением) -> naive UTC datetime."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
    text = str(value).strip().replace("Z", "+00:00")
    if text.endswith("+00:00"):
        pass
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


class Student(SyncMixin, db.Model):
    __tablename__ = "student"

    full_name = db.Column(db.String(200), nullable=False, default="")
    phone = db.Column(db.String(64), default="")
    email = db.Column(db.String(128), default="")
    parent_name = db.Column(db.String(200), default="")
    parent_phone = db.Column(db.String(64), default="")
    parent_email = db.Column(db.String(128), default="")
    grade = db.Column(db.String(32), default="")          # класс / возраст
    color = db.Column(db.String(16), default="#4f7cff")   # HEX-цвет плитки
    price = db.Column(db.Float, default=0.0)              # цена за занятие
    notes = db.Column(db.Text, default="")
    is_active = db.Column(db.Boolean, default=True)

    SYNC_FIELDS = (
        "full_name", "phone", "email", "parent_name", "parent_phone",
        "parent_email", "grade", "color", "price", "notes", "is_active",
    )

    def to_dict(self) -> dict:
        data = super().to_dict()
        data["price"] = float(self.price or 0)
        return data


class StudentGroup(SyncMixin, db.Model):
    """Группа (класс). Имя таблицы — student_group, т.к. `group` зарезервировано."""

    __tablename__ = "student_group"

    name = db.Column(db.String(200), nullable=False, default="")
    subject = db.Column(db.String(200), default="")
    color = db.Column(db.String(16), default="#22b07d")
    description = db.Column(db.Text, default="")
    price = db.Column(db.Float, default=0.0)
    is_active = db.Column(db.Boolean, default=True)

    SYNC_FIELDS = ("name", "subject", "color", "description", "price", "is_active")

    def to_dict(self) -> dict:
        data = super().to_dict()
        data["price"] = float(self.price or 0)
        return data


class GroupMember(SyncMixin, db.Model):
    """Членство ученика в группе (многие-ко-многим с мягким удалением)."""

    __tablename__ = "group_member"
    __table_args__ = (
        db.Index("ix_group_member_pair", "student_id", "group_id"),
    )

    student_id = db.Column(db.String(36), nullable=False, index=True)
    group_id = db.Column(db.String(36), nullable=False, index=True)

    SYNC_FIELDS = ("student_id", "group_id")


class Lesson(SyncMixin, db.Model):
    __tablename__ = "lesson"
    __table_args__ = (
        db.Index("ix_lesson_owner_start", "owner_id", "start_at"),
    )

    # individual | group
    type = db.Column(db.String(16), nullable=False, default="individual")
    student_id = db.Column(db.String(36), index=True)   # для индивидуальных
    group_id = db.Column(db.String(36), index=True)     # для групповых
    subject = db.Column(db.String(200), default="")
    start_at = db.Column(db.DateTime, nullable=False, index=True)
    end_at = db.Column(db.DateTime, nullable=False)
    status = db.Column(db.String(32), default="planned", nullable=False)
    # planned | conducted | cancelled_teacher | cancelled_student | rescheduled
    cancel_reason = db.Column(db.String(255), default="")
    note = db.Column(db.Text, default="")
    series_id = db.Column(db.String(36), index=True)    # UUID серии повторов
    location = db.Column(db.String(64), default="")     # очно / онлайн
    location_url = db.Column(db.String(255), default="")

    SYNC_FIELDS = (
        "type", "student_id", "group_id", "subject", "start_at", "end_at",
        "status", "cancel_reason", "note", "series_id", "location", "location_url",
    )

    def to_dict(self) -> dict:
        data = super().to_dict()
        data["start_at"] = iso(self.start_at)
        data["end_at"] = iso(self.end_at)
        return data


class Attendance(SyncMixin, db.Model):
    """Посещаемость и списание занятия с баланса ученика."""

    __tablename__ = "attendance"
    __table_args__ = (
        db.Index("ix_attendance_lesson_student", "lesson_id", "student_id"),
    )

    lesson_id = db.Column(db.String(36), nullable=False, index=True)
    student_id = db.Column(db.String(36), nullable=False, index=True)
    status = db.Column(db.String(16), default="present")  # present | absent | sick
    charged = db.Column(db.Boolean, default=True)         # списано ли занятие

    SYNC_FIELDS = ("lesson_id", "student_id", "status", "charged")


class Payment(SyncMixin, db.Model):
    """Платёж за пакет занятий."""

    __tablename__ = "payment"

    student_id = db.Column(db.String(36), nullable=False, index=True)
    paid_at = db.Column(db.DateTime, nullable=False, index=True)
    amount = db.Column(db.Float, nullable=False, default=0.0)   # сумма в валюте
    lessons_count = db.Column(db.Integer, nullable=False, default=1)  # оплачено занятий
    method = db.Column(db.String(32), default="cash")  # cash | transfer | card
    comment = db.Column(db.String(255), default="")

    SYNC_FIELDS = ("student_id", "paid_at", "amount", "lessons_count", "method", "comment")

    def to_dict(self) -> dict:
        data = super().to_dict()
        data["paid_at"] = iso(self.paid_at)
        data["amount"] = float(self.amount or 0)
        data["lessons_count"] = int(self.lessons_count or 0)
        return data


class Setting(SyncMixin, db.Model):
    """Настройки учителя (ключ-значение, значение — JSON-строка)."""

    __tablename__ = "teacher_setting"

    key = db.Column(db.String(64), nullable=False, index=True)
    value = db.Column(db.Text, default="")

    SYNC_FIELDS = ("key", "value")


class SyncLog(db.Model):
    """Журнал изменений — источник токена синхронизации.

    Клиент передаёт последний виденный id, сервер отдаёт все записи с id больше.
    Это устойчивее таймстампов: MySQL/SQLite могут округлять время.
    """

    __tablename__ = "sync_log"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    owner_id = db.Column(db.Integer, nullable=False, index=True)
    entity = db.Column(db.String(32), nullable=False)
    entity_id = db.Column(db.String(36), nullable=False, index=True)
    op = db.Column(db.String(16), default="upsert")
    created_at = db.Column(db.DateTime, default=utcnow)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "entity": self.entity,
            "entity_id": self.entity_id,
            "op": self.op,
            "created_at": iso(self.created_at),
        }


class ConflictLog(db.Model):
    """Журнал конфликтов синхронизации (виден учителю в уведомлениях)."""

    __tablename__ = "conflict_log"

    id = db.Column(db.Integer, primary_key=True)
    owner_id = db.Column(db.Integer, nullable=False, index=True)
    entity = db.Column(db.String(32), nullable=False)
    entity_id = db.Column(db.String(36), nullable=False)
    detail = db.Column(db.Text, default="")
    created_at = db.Column(db.DateTime, default=utcnow)


# Реестр синхронизируемых сущностей: имя -> модель.
ENTITIES = {
    "student": Student,
    "group": StudentGroup,
    "group_member": GroupMember,
    "lesson": Lesson,
    "attendance": Attendance,
    "payment": Payment,
    "setting": Setting,
}