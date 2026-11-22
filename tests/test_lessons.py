"""Тесты повторяющихся занятий, пересечений и правил списания."""
from datetime import datetime, timedelta

from app.models import Lesson, db, new_id
from app.services import (
    build_series_dates, charge_rule_for_attendance, charge_rule_for_status,
    find_overlaps, has_overlap, expand_series,
)

START = datetime(2024, 1, 10, 10, 0)  # среда


def test_series_dates_weekly_two_weekdays():
    # Пн и Ср, начиная со среды 10.01.2024
    dates = build_series_dates(START, [0, 2], until=None, count=4)
    assert [d.strftime("%d.%m") for d in dates] == ["10.01", "15.01", "17.01", "22.01"]
    assert all(d.hour == 10 and d.minute == 0 for d in dates)


def test_series_dates_until_limit():
    dates = build_series_dates(START, [0, 2], until=datetime(2024, 1, 16), count=None)
    assert [d.strftime("%d.%m") for d in dates] == ["10.01", "15.01"]


def test_series_dates_count_limit_single_weekday():
    dates = build_series_dates(START, [2], until=None, count=3)
    assert [d.strftime("%d.%m") for d in dates] == ["10.01", "17.01", "24.01"]


def test_series_dates_defaults_to_start_weekday():
    dates = build_series_dates(START, [], until=None, count=2)
    assert [d.weekday() for d in dates] == [2, 2]


def test_expand_series_preserves_duration():
    payload = {
        "type": "individual", "student_id": "s1",
        "start_at": "2024-01-10T10:00:00Z", "end_at": "2024-01-10T11:30:00Z",
    }
    items = expand_series(payload, [2], until=None, count=2)
    assert len(items) == 2
    for item in items:
        start = datetime.fromisoformat(item["start_at"].replace("Z", ""))
        end = datetime.fromisoformat(item["end_at"].replace("Z", ""))
        assert end - start == timedelta(minutes=90)


def _add_lesson(owner_id, start, end, status="planned", lesson_type="individual",
                student_id="s1", group_id=None):
    lesson = Lesson(
        id=new_id(), owner_id=owner_id, type=lesson_type, student_id=student_id,
        group_id=group_id, start_at=start, end_at=end, status=status,
    )
    db.session.add(lesson)
    db.session.commit()
    return lesson


def test_overlap_detection(app, user_id):
    with app.app_context():
        first = _add_lesson(user_id, datetime(2024, 5, 1, 10, 0), datetime(2024, 5, 1, 11, 0))
        assert has_overlap(user_id, "2024-05-01T10:30:00Z", "2024-05-01T12:00:00Z")
        assert not has_overlap(user_id, "2024-05-01T11:00:00Z", "2024-05-01T12:00:00Z")
        # Границы не считаются пересечением.
        assert not has_overlap(user_id, "2024-05-01T09:00:00Z", "2024-05-01T10:00:00Z")
        # Само занятие исключается из проверки.
        assert not has_overlap(user_id, "2024-05-01T10:30:00Z", "2024-05-01T11:30:00Z",
                               exclude_id=first.id)


def test_overlap_ignores_cancelled(app, user_id):
    with app.app_context():
        _add_lesson(user_id, datetime(2024, 5, 1, 10, 0), datetime(2024, 5, 1, 11, 0),
                    status="cancelled_student")
        assert not has_overlap(user_id, "2024-05-01T10:30:00Z", "2024-05-01T11:30:00Z")
        _add_lesson(user_id, datetime(2024, 5, 1, 10, 0), datetime(2024, 5, 1, 11, 0),
                    status="conducted")
        overlaps = find_overlaps(user_id, "2024-05-01T10:30:00Z", "2024-05-01T11:30:00Z")
        assert len(overlaps) == 1
        assert overlaps[0].status == "conducted"


def test_overlap_different_owner_isolated(app, user_id):
    with app.app_context():
        _add_lesson(user_id, datetime(2024, 5, 1, 10, 0), datetime(2024, 5, 1, 11, 0))
        assert not has_overlap(user_id + 1, "2024-05-01T10:30:00Z", "2024-05-01T11:30:00Z")


def test_charge_rules():
    assert charge_rule_for_status("conducted", {}) is True
    assert charge_rule_for_status("cancelled_teacher", {}) is False
    assert charge_rule_for_status("rescheduled", {}) is False
    assert charge_rule_for_status("cancelled_student", {}) is False
    assert charge_rule_for_status("cancelled_student",
                                  {"charge_for_cancelled_by_student": True}) is True

    assert charge_rule_for_attendance("present", {}) is True
    assert charge_rule_for_attendance("absent", {}) is True   # прогул списывается
    assert charge_rule_for_attendance("sick", {}) is False    # болезнь — по настройке
    assert charge_rule_for_attendance("sick", {"charge_for_sick": True}) is True


def test_lesson_api_overlap_endpoint(auth_client):
    response = auth_client.post("/api/lessons", json={
        "id": new_id(), "type": "individual", "student_id": "s1",
        "start_at": "2024-06-01T10:00:00Z", "end_at": "2024-06-01T11:00:00Z",
        "status": "planned",
    })
    assert response.status_code == 201

    response = auth_client.get(
        "/api/lessons/overlaps?start=2024-06-01T10:30:00Z&end=2024-06-01T12:00:00Z")
    assert response.status_code == 200
    assert len(response.get_json()) == 1

    response = auth_client.get(
        "/api/lessons/overlaps?start=2024-06-01T11:00:00Z&end=2024-06-01T12:00:00Z")
    assert response.get_json() == []


def test_lesson_api_rejects_invalid(auth_client):
    response = auth_client.post("/api/lessons", json={
        "id": new_id(), "type": "individual", "student_id": "s1",
        "start_at": "2024-06-01T11:00:00Z", "end_at": "2024-06-01T10:00:00Z",
    })
    assert response.status_code == 400