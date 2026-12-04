"""Журнал посещаемости: страница, ссылки на неё и отметки, приходящие через синхронизацию."""
from app.models import new_id


def change(entity, entity_id, payload, version=1, updated_at="2024-05-01T10:00:00Z",
           op="upsert"):
    return {
        "entity": entity, "op": op, "id": entity_id, "payload": payload,
        "version": version, "updated_at": updated_at,
    }


def student_payload(name):
    return {
        "full_name": name, "phone": "", "email": "", "parent_name": "", "parent_phone": "",
        "parent_email": "", "grade": "", "color": "#FF8700", "price": 900, "notes": "",
        "is_active": True,
    }


def payment_payload(student_id):
    return {
        "student_id": student_id, "paid_at": "2024-05-01T09:00:00Z",
        "amount": 900, "lessons_count": 1, "method": "cash", "comment": "",
    }


def test_journal_page_requires_login(client):
    response = client.get("/journal")
    assert response.status_code in (302, 401)


def test_journal_page_renders_with_navigation(auth_client):
    response = auth_client.get("/journal")
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert 'data-page="journal"' in html
    assert 'id="journal-root"' in html
    # Один объединённый список «класс или ученик».
    assert 'id="journal-target"' in html
    # Пункт меню есть и в верхней, и в нижней навигации.
    assert html.count('href="/journal"') == 2


def test_group_and_student_pages_link_to_journal(auth_client):
    group_id, student_id = new_id(), new_id()
    assert auth_client.post("/api/groups", json={
        "id": group_id, "name": "Математика 9 класс"}).status_code == 201
    assert auth_client.post("/api/students", json={
        "id": student_id, **student_payload("Анна Смирнова")}).status_code == 201

    group_html = auth_client.get(f"/groups/{group_id}").get_data(as_text=True)
    assert f'href="/journal?group={group_id}"' in group_html
    student_html = auth_client.get(f"/students/{student_id}").get_data(as_text=True)
    assert f'href="/journal?student={student_id}"' in student_html


def test_marks_follow_charge_rules(auth_client):
    """Отметки журнала — те же записи посещаемости: «не был» списывается, «болел» — нет."""
    group_id = "1c1c1c1c-1c1c-41c1-8c1c-1c1c1c1c1c1c"
    anna = "2d2d2d2d-2d2d-42d2-8d2d-2d2d2d2d2d2d"
    boris = "3e3e3e3e-3e3e-43e3-8e3e-3e3e3e3e3e3e"
    vera = "4f4f4f4f-4f4f-44f4-8f4f-4f4f4f4f4f4f"
    lesson_id = "5a5a5a5a-5a5a-45a5-8a5a-5a5a5a5a5a5a"
    auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        change("student", anna, student_payload("Анна Смирнова")),
        change("student", boris, student_payload("Борис Петров")),
        change("student", vera, student_payload("Вера Козлова")),
        change("payment", "6b6b6b6b-6b6b-46b6-8b6b-6b6b6b6b6b6b", payment_payload(anna)),
        change("payment", "7c7c7c7c-7c7c-47c7-8c7c-7c7c7c7c7c7c", payment_payload(boris)),
        change("group", group_id, {"name": "Математика 9 класс"}),
        change("group_member", "8d8d8d8d-8d8d-48d8-8d8d-8d8d8d8d8d8d",
               {"group_id": group_id, "student_id": anna}),
        change("group_member", "9e9e9e9e-9e9e-49e9-8e9e-9e9e9e9e9e9e",
               {"group_id": group_id, "student_id": boris}),
        change("lesson", lesson_id, {
            "type": "group", "student_id": None, "group_id": group_id,
            "subject": "Алгебра", "start_at": "2024-05-10T10:00:00Z",
            "end_at": "2024-05-10T11:00:00Z", "status": "conducted",
        }),
    ]})

    # Строки посещаемости проведённого занятия сервер создаёт сам — как в форме занятия.
    lesson = auth_client.get(f"/api/lessons/{lesson_id}").get_json()
    rows = {row["student_id"]: row for row in lesson["attendance"]}
    assert set(rows) == {anna, boris}

    # Журнал: Анна не была, Борис болел; Вере (вне группы) отметка ставится впервые.
    def mark(student_id, status, charged):
        row = rows.get(student_id)
        return change("attendance", row["id"] if row else new_id(), {
            "lesson_id": lesson_id, "student_id": student_id,
            "status": status, "charged": charged,
        }, version=(row["version"] + 1) if row else 1, updated_at="2024-05-20T10:00:00Z")

    response = auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        mark(anna, "absent", True),
        mark(boris, "sick", False),
        mark(vera, "absent", True),
    ]})
    assert response.get_json()["errors"] == []

    def conducted(student_id):
        return auth_client.get(f"/api/students/{student_id}/balance").get_json()["conducted"]

    assert conducted(anna) == 1    # прогул списывается
    assert conducted(boris) == 0   # болезнь — по настройке charge_for_sick (выключена)
    assert conducted(vera) == 1    # строка, созданная в журнале, дошла до сервера

    statuses = {row["student_id"]: row["status"] for row in auth_client.get(
        f"/api/lessons/{lesson_id}").get_json()["attendance"]}
    assert statuses == {anna: "absent", boris: "sick", vera: "absent"}

    # Статусы отметок — только был / не был / болел.
    response = auth_client.post("/api/sync", json={"last_sync_token": 0, "changes": [
        change("attendance", new_id(), {
            "lesson_id": lesson_id, "student_id": vera, "status": "late", "charged": True}),
    ]})
    assert any("статус посещаемости" in error for error in response.get_json()["errors"])
