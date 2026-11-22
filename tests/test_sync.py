"""Тесты API синхронизации: применение изменений, конфликты, идемпотентность."""
from app.models import ConflictLog, Payment, Student, SyncLog, db


def change(entity, entity_id, payload, version=1, updated_at="2024-05-01T10:00:00Z",
           op="upsert"):
    return {
        "entity": entity, "op": op, "id": entity_id, "payload": payload,
        "version": version, "updated_at": updated_at,
    }


def student_payload(name="Анна Смирнова"):
    return {
        "full_name": name, "phone": "+7 900 000-00-00", "email": "a@example.com",
        "parent_name": "", "parent_phone": "", "parent_email": "", "grade": "9 класс",
        "color": "#4f7cff", "price": 1000, "notes": "", "is_active": True,
    }


def payment_payload(student_id, lessons_count=5, amount=5000):
    return {
        "student_id": student_id, "paid_at": "2024-05-01T09:00:00Z",
        "amount": amount, "lessons_count": lessons_count, "method": "cash",
        "comment": "пакет",
    }


def test_sync_requires_auth(client):
    response = client.post("/api/sync", json={"last_sync_token": 0, "changes": []})
    assert response.status_code in (401, 302)


def test_initial_state_empty(auth_client):
    response = auth_client.get("/api/sync/state")
    assert response.status_code == 200
    data = response.get_json()
    assert data["token"] == 0
    assert data["changes"] == []


def test_sync_applies_changes_and_returns_token(auth_client):
    student_id = "11111111-1111-4111-8111-111111111111"
    response = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload())],
    })
    assert response.status_code == 200
    data = response.get_json()
    assert data["errors"] == []
    assert data["conflicts"] == []
    assert data["token"] > 0
    assert any(c["id"] == student_id for c in data["changes"])

    state = auth_client.get("/api/sync/state").get_json()
    names = [c["full_name"] for c in state["changes"] if c["entity"] == "student"]
    assert "Анна Смирнова" in names


def test_sync_idempotent_no_duplicates(auth_client, app):
    payment_id = "22222222-2222-4222-8222-222222222222"
    student_id = "33333333-3333-4333-8333-333333333333"
    changes = [
        change("student", student_id, student_payload()),
        change("payment", payment_id, payment_payload(student_id)),
    ]
    for _ in range(3):  # повторная отправка не должна дублировать записи
        response = auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": changes})
        assert response.status_code == 200

    with app.app_context():
        assert Payment.query.filter_by(id=payment_id).count() == 1
        assert Student.query.filter_by(id=student_id).count() == 1


def test_offline_payment_is_never_lost(auth_client, app):
    """Платёж, созданный офлайн, сохраняется всегда (идемпотентность по UUID)."""
    payment_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    payment_b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    student_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload())],
    })
    # Два устройства создают разные платежи.
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("payment", payment_a, payment_payload(student_id, 5, 5000))],
    })
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("payment", payment_b, payment_payload(student_id, 3, 3000))],
    })
    # Повторная отправка платежа A ничего не ломает.
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("payment", payment_a, payment_payload(student_id, 5, 5000))],
    })
    with app.app_context():
        assert Payment.query.filter_by(student_id=student_id, deleted=False).count() == 2


def test_conflict_last_write_wins(auth_client, app):
    student_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Исходное имя"),
                           version=1, updated_at="2024-05-01T10:00:00Z")],
    })
    # Устройство A обновляет запись позже.
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Новое имя"),
                           version=2, updated_at="2024-05-02T10:00:00Z")],
    })
    # Устройство B шлёт устаревшее изменение — оно проигрывает и логируется.
    response = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Старое имя"),
                           version=1, updated_at="2024-05-01T12:00:00Z")],
    })
    data = response.get_json()
    assert len(data["conflicts"]) == 1
    assert data["conflicts"][0]["id"] == student_id

    with app.app_context():
        assert Student.query.filter_by(id=student_id).first().full_name == "Новое имя"
        assert ConflictLog.query.filter_by(entity_id=student_id).count() >= 1

    conflicts = auth_client.get("/api/sync/conflicts").get_json()
    assert any(c["entity_id"] == student_id for c in conflicts)


def test_equal_version_keeps_server_state(auth_client, app):
    """Одинаковая версия — конфликт решается по времени (позднее не откатывается)."""
    student_id = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Версия один"),
                           version=1, updated_at="2024-05-01T10:00:00Z")],
    })
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Версия два"),
                           version=1, updated_at="2024-05-01T11:00:00Z")],
    })
    with app.app_context():
        assert Student.query.filter_by(id=student_id).first().full_name == "Версия два"


def test_delete_creates_tombstone_and_propagates(auth_client):
    student_id = "ffffffff-ffff-4fff-8fff-ffffffffffff"
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload())],
    })
    response = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, {}, version=2,
                           updated_at="2024-05-03T10:00:00Z", op="delete")],
    })
    assert response.status_code == 200

    state = auth_client.get("/api/sync/state").get_json()
    record = next(c for c in state["changes"]
                  if c["entity"] == "student" and c["id"] == student_id)
    assert record["deleted"] is True


def test_incremental_sync_by_token(auth_client):
    student_id = "12121212-1212-4212-8212-121212121212"
    first = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload())],
    }).get_json()
    token = first["token"]

    # С этого момента новых изменений нет.
    second = auth_client.post("/api/sync", json={
        "last_sync_token": token, "changes": [],
    }).get_json()
    assert second["changes"] == []
    assert second["token"] == token

    # Изменение на другом устройстве появляется в ответе.
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload("Обновлено"),
                           version=3, updated_at="2024-05-04T10:00:00Z")],
    })
    third = auth_client.post("/api/sync", json={
        "last_sync_token": token, "changes": [],
    }).get_json()
    assert len(third["changes"]) == 1
    assert third["changes"][0]["full_name"] == "Обновлено"


def test_sync_validation_errors(auth_client):
    response = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", "34343434-3434-4434-8434-343434343434",
                           {"full_name": ""})],
    })
    data = response.get_json()
    assert data["errors"]
    state = auth_client.get("/api/sync/state").get_json()
    assert not [c for c in state["changes"] if c["entity"] == "student"]


def test_foreign_records_are_rejected(auth_client, app):
    """Записи чужого учителя не доступны через синхронизацию."""
    with app.app_context():
        from app.models import User
        other = User(username="other")
        other.set_password("x")
        db.session.add(other)
        db.session.commit()
        foreign_id = "56565656-5656-4656-8656-565656565656"
        db.session.add(Student(id=foreign_id, owner_id=other.id, full_name="Чужой ученик"))
        db.session.commit()

    response = auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", foreign_id, student_payload("Подмена"), version=9,
                           updated_at="2024-06-01T10:00:00Z")],
    })
    data = response.get_json()
    assert any("Чужая запись" in error for error in data["errors"])

    with app.app_context():
        assert Student.query.filter_by(id=foreign_id).first().full_name == "Чужой ученик"


def test_conducted_lesson_is_charged_automatically(auth_client, app):
    """Занятие «проведено», пришедшее через синхронизацию, списывается с баланса."""
    student_id = "78787878-7878-4878-8878-787878787878"
    lesson_id = "89898989-8989-4989-8898-989898989898"
    payment_id = "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a"
    auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        change("student", student_id, student_payload()),
        change("payment", payment_id, payment_payload(student_id, lessons_count=2)),
        change("lesson", lesson_id, {
            "type": "individual", "student_id": student_id, "group_id": None,
            "subject": "Алгебра", "start_at": "2024-05-10T10:00:00Z",
            "end_at": "2024-05-10T11:00:00Z", "status": "conducted",
            "cancel_reason": "", "note": "", "series_id": None,
            "location": "очно", "location_url": "",
        }),
    ]})

    data = auth_client.get(f"/api/students/{student_id}/balance-sheet").get_json()
    assert data["balance"]["paid_lessons"] == 2
    assert data["balance"]["conducted"] == 1
    assert data["balance"]["remaining"] == 1
    assert len(data["charges"]) == 1

    # Повторная синхронизация того же занятия не создаёт второе списание.
    auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        change("lesson", lesson_id, {
            "type": "individual", "student_id": student_id, "group_id": None,
            "subject": "Алгебра", "start_at": "2024-05-10T10:00:00Z",
            "end_at": "2024-05-10T11:00:00Z", "status": "conducted",
        }),
    ]})
    data = auth_client.get(f"/api/students/{student_id}/balance-sheet").get_json()
    assert data["balance"]["conducted"] == 1


def test_attendance_from_client_not_duplicated(auth_client, app):
    """Строка посещаемости клиента и созданная сервером не задваивают списание."""
    student_id = "abababab-abab-4bab-8bab-abababababab"
    lesson_id = "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc"
    attendance_id = "cdcdcdcd-cdcd-4ccd-8ccd-cdcdcdcdcdcd"
    auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        change("student", student_id, student_payload()),
        change("payment", "dedededed-dede-4ded-8ded-dededededede",
               payment_payload(student_id, lessons_count=3)),
        change("lesson", lesson_id, {
            "type": "individual", "student_id": student_id, "group_id": None,
            "subject": "Физика", "start_at": "2024-05-11T10:00:00Z",
            "end_at": "2024-05-11T11:00:00Z", "status": "conducted",
        }),
        change("attendance", attendance_id, {
            "lesson_id": lesson_id, "student_id": student_id,
            "status": "present", "charged": True,
        }),
    ]})
    data = auth_client.get(f"/api/students/{student_id}/balance-sheet").get_json()
    assert data["balance"]["conducted"] == 1
    with app.app_context():
        from app.models import Attendance
        rows = Attendance.query.filter_by(lesson_id=lesson_id, student_id=student_id,
                                          deleted=False).all()
        assert len(rows) == 1


def test_sync_log_grows_with_changes(auth_client, app):
    student_id = "67676767-6767-4767-8767-676767676767"
    auth_client.post("/api/sync", json={
        "last_sync_token": 0,
        "changes": [change("student", student_id, student_payload())],
    })
    with app.app_context():
        assert SyncLog.query.filter_by(entity_id=student_id).count() >= 1