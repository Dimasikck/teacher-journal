"""Тесты расчёта баланса ученика (пакеты занятий)."""
from app.models import Attendance, Payment, db, new_id, utcnow
from app.services import balance_for_student, compute_balance


def make_payment(student_id, lessons_count=1, amount=1000.0):
    return {"lessons_count": lessons_count, "amount": amount}


_lesson_counter = [0]


def make_charge(student_id):
    """Строка списания одного занятия (lesson_id уникален)."""
    _lesson_counter[0] += 1
    return {"charged": True, "lesson_id": f"lesson-{_lesson_counter[0]}"}


def test_balance_simple():
    balance = compute_balance(
        [make_payment("s", 8, 8000), make_payment("s", 2, 2000)],
        [make_charge("s") for _ in range(3)],
    )
    assert balance["paid_lessons"] == 10
    assert balance["conducted"] == 3
    assert balance["remaining"] == 7
    assert balance["debt"] == 0
    assert balance["ok"] is True
    assert balance["paid_amount"] == 10000.0


def test_balance_debt_when_more_lessons_than_paid():
    balance = compute_balance([make_payment("s", 2)], [make_charge("s") for _ in range(5)])
    assert balance["paid_lessons"] == 2
    assert balance["conducted"] == 5
    assert balance["remaining"] == -3
    assert balance["debt"] == 3
    assert balance["ok"] is False


def test_balance_zero_and_empty():
    balance = compute_balance([], [])
    assert balance["paid_lessons"] == 0
    assert balance["remaining"] == 0
    assert balance["debt"] == 0
    assert balance["ok"] is False  # ноль оплаченных — не «в плюсе»


def test_balance_rounds_money():
    balance = compute_balance([{"lessons_count": 1, "amount": 100.123}], [])
    assert balance["paid_amount"] == 100.12


def test_balance_for_student_from_database(app, user_id):
    with app.app_context():
        student_id = new_id()
        from app.models import Student
        db.session.add(Student(id=student_id, owner_id=user_id, full_name="Тест"))
        db.session.add(Payment(id=new_id(), owner_id=user_id, student_id=student_id,
                               paid_at=utcnow(), amount=5000, lessons_count=5,
                               method="cash"))
        lesson_id = new_id()
        for index in range(2):
            db.session.add(Attendance(id=new_id(), owner_id=user_id,
                                      lesson_id=f"{lesson_id}-{index}",
                                      student_id=student_id, status="present", charged=True))
        # Не списанное занятие не уменьшает баланс.
        db.session.add(Attendance(id=new_id(), owner_id=user_id, lesson_id=lesson_id,
                                  student_id=student_id, status="present", charged=False))
        db.session.commit()

        balance = balance_for_student(student_id)
        assert balance["paid_lessons"] == 5
        assert balance["conducted"] == 2
        assert balance["remaining"] == 3


def test_balance_sheet_api(auth_client, app, user_id):
    with app.app_context():
        from app.models import Student
        student = Student(id=new_id(), owner_id=user_id, full_name="Анна")
        db.session.add(student)
        db.session.commit()
        student_id = student.id

    response = auth_client.post("/api/payments", json={
        "id": new_id(), "student_id": student_id, "paid_at": "2024-05-01T10:00:00Z",
        "amount": 2000, "lessons_count": 2, "method": "cash",
    })
    assert response.status_code == 201

    response = auth_client.get(f"/api/students/{student_id}/balance-sheet")
    assert response.status_code == 200
    data = response.get_json()
    assert data["balance"]["paid_lessons"] == 2
    assert data["balance"]["remaining"] == 2