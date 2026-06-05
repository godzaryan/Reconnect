import os
import secrets

BASE_DIR = os.path.abspath(os.path.dirname(__file__))


class Config:
    SECRET_KEY = os.environ.get('SECRET_KEY', secrets.token_hex(32))
    DATABASE_PATH = os.path.join(BASE_DIR, 'reconnect.db')
    UPLOAD_FOLDER = os.path.join(BASE_DIR, 'static', 'uploads')
    MAX_CONTENT_LENGTH = 10 * 1024 * 1024  # 10 MB
    ALLOWED_EXTENSIONS = {
        'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg',
        'pdf', 'doc', 'docx', 'txt', 'zip', 'rar',
        'mp3', 'mp4', 'mov', 'py', 'js', 'json', 'csv'
    }
    PORT = int(os.environ.get('PORT', 5000))
    SESSION_PERMANENT = True
    SESSION_TYPE = 'filesystem'
    MESSAGE_HISTORY_LIMIT = 200
