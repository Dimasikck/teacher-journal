"""Общие фикстуры pytest."""
import os
import sys

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from config import Config  # noqa: E402
from app import create_app  # noqa: E402
from app.models import User, db  # noqa: E402


class TestConfig(Config):
    TESTING = True
    WTF_CSRF_ENABLED = False
    SQLALCHEMY_DATABASE_URI = "sqlite://"  # in-memory, отдельная БД на каждый тест
    SERVER_NAME = "localhost"


@pytest.fixture()
def app(tmp_path):
    class LocalTestConfig(TestConfig):
        SQLALCHEMY_DATABASE_URI = f"sqlite:///{tmp_path / 'test.db'}"

    app = create_app(LocalTestConfig)
    with app.app_context():
        user = User(username="teacher", teacher_name="Тест Учителев",
                    school_name="Тестовая школа")
        user.set_password("secret")
        db.session.add(user)
        db.session.commit()
    yield app


@pytest.fixture()
def client(app):
    return app.test_client()


@pytest.fixture()
def auth_client(client):
    response = client.post("/auth/login", data={
        "username": "teacher", "password": "secret", "remember": True,
    })
    assert response.status_code in (302, 200)
    return client


@pytest.fixture()
def user_id(app):
    with app.app_context():
        return User.query.filter_by(username="teacher").first().id