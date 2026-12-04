"""HTML-страницы приложения (оболочка PWA).

Все данные на страницы подтягивает клиентский JS из IndexedDB,
поэтому страницы одинаково работают онлайн и офлайн.
"""
import os

from flask import Blueprint, render_template, abort, send_from_directory, current_app
from flask_login import login_required, current_user

from .models import Student, StudentGroup, db
from .settings import get_settings

views_bp = Blueprint("views", __name__)


@views_bp.app_context_processor
def inject_globals():
    """Отдать шаблонам настройки и текущего пользователя."""
    from flask import session
    from flask_wtf.csrf import generate_csrf
    settings = get_settings(current_user.id) if current_user.is_authenticated else {}
    return {
        "settings": settings,
        "csrf_token": generate_csrf,
        "app_version": "1.0.0",
    }


@views_bp.route("/")
@login_required
def index():
    return render_template("dashboard.html", page="dashboard")


@views_bp.route("/calendar")
@login_required
def calendar():
    return render_template("calendar.html", page="calendar")


@views_bp.route("/students")
@login_required
def students():
    return render_template("students.html", page="students")


@views_bp.route("/students/<student_id>")
@login_required
def student_detail(student_id: str):
    student = db.session.get(Student, student_id)
    if student is None or student.owner_id != current_user.id or student.deleted:
        abort(404)
    return render_template("student_detail.html", page="students", student=student.to_dict())


@views_bp.route("/groups")
@login_required
def groups():
    return render_template("groups.html", page="groups")


@views_bp.route("/groups/<group_id>")
@login_required
def group_detail(group_id: str):
    group = db.session.get(StudentGroup, group_id)
    if group is None or group.owner_id != current_user.id or group.deleted:
        abort(404)
    return render_template("group_detail.html", page="groups", group=group.to_dict())


@views_bp.route("/journal")
@login_required
def journal():
    """Журнал посещаемости: класс (группа) или ученик выбираются на клиенте (?group= / ?student=)."""
    return render_template("journal.html", page="journal")


@views_bp.route("/payments")
@login_required
def payments():
    return render_template("payments.html", page="payments")


@views_bp.route("/reports")
@login_required
def reports():
    return render_template("reports.html", page="reports")


@views_bp.route("/settings")
@login_required
def settings_page():
    return render_template("settings.html", page="settings")


@views_bp.route("/offline")
def offline():
    """Страница-заглушка для незакэшированных маршрутов (офлайн)."""
    return render_template("offline.html")


# --- PWA: service worker и манифест отдаются с корня, чтобы scope был "/" ---

@views_bp.route("/sw.js")
def service_worker():
    directory = os.path.join(current_app.root_path, "static")
    response = send_from_directory(directory, "sw.js")
    response.headers["Content-Type"] = "application/javascript; charset=utf-8"
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache"
    return response


@views_bp.route("/manifest.webmanifest")
def webmanifest():
    directory = os.path.join(current_app.root_path, "static")
    response = send_from_directory(directory, "manifest.webmanifest")
    response.headers["Content-Type"] = "application/manifest+json; charset=utf-8"
    return response