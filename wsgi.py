"""WSGI-точка входа для PythonAnywhere (и локального запуска).

На PythonAnywhere в файле WSGI-конфигурации укажите путь к этому файлу:
    from wsgi import application
"""
from app import create_app

application = create_app()
app = application  # удобно для `flask run` / отладки

if __name__ == "__main__":
    application.run(debug=True)