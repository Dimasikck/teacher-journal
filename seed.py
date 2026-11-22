"""Демо-данные: 3 группы, 8 учеников, занятия на 2 недели, платежи.

Запуск:
    python seed.py                 # для первого пользователя
    python seed.py --username ivan  # для конкретного пользователя
"""
import argparse
import random
import uuid
from datetime import datetime, timedelta

from app import create_app
from app.models import (
    Attendance, GroupMember, Lesson, Payment, Student, StudentGroup, User, db, new_id, utcnow,
)
from app.services import group_students

NAMES = [
    "Анна Смирнова", "Иван Петров", "Мария Иванова", "Алексей Козлов",
    "Ольга Новикова", "Дмитрий Соколов", "Елена Морозова", "Павел Волков",
]
GROUPS = [
    ("Математика 9 класс", "Математика", "#FF8700"),
    ("Английский B2", "Английский язык", "#6EAC06"),
    ("Подготовка к ОГЭ", "Математика", "#8A5A2B"),
]
# Цвета учеников — из фирменной палитры (см. app/static/js/ui.js PALETTE).
STUDENT_COLORS = [
    "#FF8700", "#6EAC06", "#FFB45C", "#B7E66A", "#1B140B",
    "#C0392B", "#2F6F4E", "#8A5A2B", "#A33E6B", "#4C6B8A",
]


def seed(username: str | None) -> None:
    app = create_app()
    with app.app_context():
        user = User.query.filter_by(username=username).first() if username else User.query.first()
        if user is None:
            print("Пользователь не найден. Сначала выполните: flask create-user")
            return

        now = utcnow()
        groups = []
        for name, subject, color in GROUPS:
            group = StudentGroup(
                id=new_id(), owner_id=user.id, name=name, subject=subject,
                color=color, price=900, is_active=True, updated_at=now, version=1,
            )
            db.session.add(group)
            groups.append(group)

        students = []
        for index, full_name in enumerate(NAMES):
            student = Student(
                id=new_id(), owner_id=user.id, full_name=full_name,
                phone=f"+7 900 000-00-{10 + index}",
                email=f"student{index + 1}@example.com",
                parent_name="Родитель Родителей" if index % 2 == 0 else "",
                parent_phone="+7 901 000-00-00" if index % 2 == 0 else "",
                grade=f"{7 + index % 4} класс",
                color=STUDENT_COLORS[index % len(STUDENT_COLORS)],
                price=900 + index % 3 * 150,
                is_active=True, updated_at=now, version=1,
            )
            db.session.add(student)
            students.append(student)

            db.session.add(GroupMember(
                id=new_id(), owner_id=user.id, group_id=groups[index % 3].id,
                student_id=student.id, updated_at=now, version=1,
            ))
            if index % 2 == 0:
                db.session.add(GroupMember(
                    id=new_id(), owner_id=user.id, group_id=groups[(index + 1) % 3].id,
                    student_id=student.id, updated_at=now, version=1,
                ))
        db.session.flush()

        # Занятия на две недели (назад и вперёд от сегодня).
        random.seed(42)
        today = now.replace(hour=0, minute=0, second=0, microsecond=0)
        for day_offset in range(-7, 8):
            day = today + timedelta(days=day_offset)
            if day.weekday() >= 5:
                continue
            for slot in range(2):
                student = students[(abs(day_offset) + slot) % len(students)]
                start = day + timedelta(hours=10 + slot * 3)
                lesson = Lesson(
                    id=new_id(), owner_id=user.id, type="individual",
                    student_id=student.id, subject="Индивидуальное занятие",
                    start_at=start, end_at=start + timedelta(minutes=60),
                    status="conducted" if day_offset < 0 else "planned",
                    location="онлайн" if slot else "очно",
                    updated_at=now, version=1,
                )
                db.session.add(lesson)
                if day_offset < 0:
                    db.session.add(Attendance(
                        id=new_id(), owner_id=user.id, lesson_id=lesson.id,
                        student_id=student.id, status="present", charged=True,
                        updated_at=now, version=1,
                    ))

            group = groups[abs(day_offset) % len(groups)]
            start = day + timedelta(hours=17)
            lesson = Lesson(
                id=new_id(), owner_id=user.id, type="group", group_id=group.id,
                subject=group.subject, start_at=start,
                end_at=start + timedelta(minutes=90),
                status="conducted" if day_offset < 0 else "planned",
                location="очно", updated_at=now, version=1,
            )
            db.session.add(lesson)
            if day_offset < 0:
                db.session.flush()
                for student in group_students(group.id):
                    db.session.add(Attendance(
                        id=new_id(), owner_id=user.id, lesson_id=lesson.id,
                        student_id=student.id, status="present", charged=True,
                        updated_at=now, version=1,
                    ))

        # Оплаты.
        for index, student in enumerate(students):
            db.session.add(Payment(
                id=new_id(), owner_id=user.id, student_id=student.id,
                paid_at=now - timedelta(days=14),
                amount=student.price * 8, lessons_count=8,
                method=["cash", "transfer", "card"][index % 3],
                comment="Пакет занятий", updated_at=now, version=1,
            ))
            if index % 3 == 0:
                db.session.add(Payment(
                    id=new_id(), owner_id=user.id, student_id=student.id,
                    paid_at=now - timedelta(days=3),
                    amount=student.price * 4, lessons_count=4,
                    method="cash", comment="Доплата", updated_at=now, version=1,
                ))

        db.session.commit()
        print(f"Демо-данные созданы для пользователя {user.username}: "
              f"{len(students)} учеников, {len(groups)} группы, занятия на 2 недели.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Заполнить базу демо-данными")
    parser.add_argument("--username", help="Логин пользователя")
    args = parser.parse_args()
    seed(args.username)