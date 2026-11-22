"""Авторизация: вход по логину и паролю, сессия на 30 дней."""
from flask import Blueprint, render_template, redirect, request, url_for, flash
from flask_login import login_user, logout_user, login_required, current_user
from flask_wtf import FlaskForm
from wtforms import StringField, PasswordField, BooleanField
from wtforms.validators import DataRequired, Length

from .models import User, db

auth_bp = Blueprint("auth", __name__, url_prefix="/auth")


class LoginForm(FlaskForm):
    username = StringField("Логин", validators=[DataRequired(), Length(max=64)])
    password = PasswordField("Пароль", validators=[DataRequired()])
    remember = BooleanField("Запомнить меня на 30 дней", default=True)


@auth_bp.route("/login", methods=["GET", "POST"])
def login():
    if current_user.is_authenticated:
        return redirect(url_for("views.index"))
    form = LoginForm()
    if form.validate_on_submit():
        user = User.query.filter_by(username=form.username.data.strip()).first()
        if user and user.check_password(form.password.data):
            login_user(user, remember=form.remember.data, force=True)
            # Постоянная сессия на 30 дней: офлайн-вход сохраняется.
            from flask import session
            session.permanent = True
            next_url = request.args.get("next")
            return redirect(next_url or url_for("views.index"))
        flash("Неверный логин или пароль")
    return render_template("auth/login.html", form=form, page="login")


@auth_bp.route("/logout", methods=["POST"])
@login_required
def logout():
    logout_user()
    return redirect(url_for("auth.login"))