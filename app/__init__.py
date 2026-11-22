"""Фабрика приложения Flask (application factory)."""
import os

import click
from flask import Flask, jsonify, request
from flask_login import LoginManager
from flask_migrate import Migrate
from flask_wtf.csrf import CSRFProtect

from config import Config
from .models import User, db

login_manager = LoginManager()
login_manager.login_view = "auth.login"
login_manager.login_message = "Пожалуйста, войдите в систему"
migrate = Migrate()
csrf = CSRFProtect()


def create_app(config_object=None) -> Flask:
    app = Flask(__name__, instance_relative_config=True)
    app.config.from_object(config_object or Config)

    # Папка instance/ создаётся автоматически (там лежит SQLite-база).
    os.makedirs(app.instance_path, exist_ok=True)

    db.init_app(app)
    migrate.init_app(app, db)
    login_manager.init_app(app)
    csrf.init_app(app)

    from .auth import auth_bp
    from .views import views_bp
    from .api import api_bp
    from .api.sync import sync_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(views_bp)
    app.register_blueprint(api_bp)
    app.register_blueprint(sync_bp)

    @login_manager.user_loader
    def load_user(user_id: str):
        try:
            return db.session.get(User, int(user_id))
        except (TypeError, ValueError):
            return None

    # Для API вместо редиректа на страницу входа отдаём 401 JSON.
    @login_manager.unauthorized_handler
    def _unauthorized():
        if request.path.startswith("/api/"):
            return jsonify({"error": "Требуется вход в систему", "code": 401}), 401
        from flask import redirect, url_for
        return redirect(url_for("auth.login", next=request.path))

    # --- Фиксация изменений БД ------------------------------------------
    # Flask-SQLAlchemy не коммитит автоматически: сохраняем всё, что изменили
    # API-запросы (CRUD, синхронизация, посещаемость), в конце успешного запроса.
    @app.after_request
    def _commit_session(response):
        if request.method in ("POST", "PUT", "PATCH", "DELETE") and response.status_code < 500:
            try:
                db.session.commit()
            except Exception:  # noqa: BLE001 — ошибка транзакции отдаётся как 500 ниже
                db.session.rollback()
                raise
        return response

    # --- Обработчики ошибок: для API — JSON, для страниц — HTML ----------
    def _wants_json() -> bool:
        return request.path.startswith("/api/")

    @app.errorhandler(400)
    @app.errorhandler(403)
    @app.errorhandler(404)
    @app.errorhandler(500)
    def _error(err):
        code = getattr(err, "code", 500)
        message = getattr(err, "description", "Ошибка")
        if _wants_json():
            return jsonify({"error": message, "code": code}), code
        from flask import render_template
        return render_template("error.html", code=code, message=message), code

    # --- CLI -------------------------------------------------------------
    @app.cli.command("create-user")
    @click.option("--username", default=None, help="Логин")
    @click.option("--password", default=None, help="Пароль")
    @click.option("--teacher", default=None, help="Имя учителя (для отчётов)")
    @click.option("--school", default="Частная школа", help="Название школы")
    def create_user(username: str | None, password: str | None,
                    teacher: str | None, school: str):
        """Создать пользователя-учителя: flask create-user --username ivan --password secret"""
        if not username:
            username = click.prompt("Логин")
        if not password:
            password = click.prompt("Пароль", hide_input=True, confirmation_prompt=True)
        if not teacher:
            teacher = click.prompt("Имя учителя (для отчётов)", default=username)
        school = school or "Частная школа"
        if User.query.filter_by(username=username).first():
            click.echo("Такой пользователь уже существует")
            return
        user = User(username=username, teacher_name=teacher, school_name=school)
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        click.echo(f"Пользователь {username} создан")

    @app.cli.command("change-password")
    @click.option("--username", default=None, help="Логин пользователя")
    @click.option("--password", default=None, help="Новый пароль")
    def change_password(username: str | None, password: str | None):
        """Сменить пароль: flask change-password --username ivan --password new-secret"""
        if not username:
            username = click.prompt("Логин")
        user = User.query.filter_by(username=username).first()
        if user is None:
            click.echo(f"Пользователь {username} не найден")
            return
        if not password:
            password = click.prompt("Новый пароль", hide_input=True, confirmation_prompt=True)
        user.set_password(password)
        db.session.commit()
        click.echo(f"Пароль пользователя {username} обновлён")

    @app.cli.command("init-db")
    def init_db():
        """Создать таблицы БД (аналог flask db upgrade для простого старта)."""
        db.create_all()
        click.echo("Таблицы созданы")

    with app.app_context():
        db.create_all()  # локально и на PythonAnywhere схема создаётся автоматически

    return app