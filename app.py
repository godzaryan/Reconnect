"""
Reconnect — TCP Chat Server
============================
Production-ready real-time chat server using Flask + Flask-SocketIO.
Communication runs over WebSocket (TCP) with automatic long-polling fallback.
"""

import os
import socket
import sqlite3
import uuid
from datetime import datetime, timedelta

import eventlet
eventlet.monkey_patch()

from flask import Flask, render_template, request, session, jsonify
from flask_socketio import SocketIO, emit, join_room, leave_room
from werkzeug.utils import secure_filename
from markupsafe import escape

from config import Config
from names import generate_random_name

# ---------------------------------------------------------------------------
# App Initialization
# ---------------------------------------------------------------------------

app = Flask(__name__)
app.config.from_object(Config)
app.config['SECRET_KEY'] = Config.SECRET_KEY
app.permanent_session_lifetime = timedelta(days=30)

socketio = SocketIO(
    app,
    cors_allowed_origins="*",
    async_mode='eventlet',
    max_http_buffer_size=10 * 1024 * 1024,
    ping_interval=25,
    ping_timeout=60,
)

# ---------------------------------------------------------------------------
# In-Memory State
# ---------------------------------------------------------------------------

online_users = {}    # sid -> {user_id, username, avatar_seed, status, joined_at}
user_sid_map = {}    # user_id -> sid (most recent connection)
typing_state = {}    # room_key -> {user_id: {username, timestamp}}

# ---------------------------------------------------------------------------
# Database Helpers
# ---------------------------------------------------------------------------

def get_db():
    """Get a new database connection."""
    db = sqlite3.connect(Config.DATABASE_PATH, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA foreign_keys=ON")
    return db


def init_db():
    """Create database tables if they don't exist."""
    db = get_db()
    db.executescript('''
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            avatar_seed TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            room_type TEXT NOT NULL CHECK(room_type IN ('public', 'private')),
            room_key TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            sender_name TEXT NOT NULL,
            avatar_seed TEXT NOT NULL,
            content TEXT,
            message_type TEXT DEFAULT 'text' CHECK(message_type IN ('text', 'image', 'file')),
            file_url TEXT,
            file_name TEXT,
            reply_to_id TEXT,
            reply_to_sender TEXT,
            reply_to_preview TEXT,
            edited INTEGER DEFAULT 0,
            deleted INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS reactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            username TEXT NOT NULL,
            user_id TEXT NOT NULL,
            UNIQUE(message_id, emoji, user_id)
        );

        CREATE INDEX IF NOT EXISTS idx_messages_room
            ON messages(room_key, created_at);
        CREATE INDEX IF NOT EXISTS idx_reactions_msg
            ON reactions(message_id);
    ''')
    db.commit()
    db.close()


def get_reactions_for_message(db, message_id):
    """Fetch reactions grouped by emoji for a single message."""
    rows = db.execute(
        'SELECT emoji, GROUP_CONCAT(username) AS users '
        'FROM reactions WHERE message_id = ? GROUP BY emoji',
        (message_id,),
    ).fetchall()
    return {r['emoji']: r['users'].split(',') for r in rows}


def load_messages(room_key, limit=200):
    """Load recent messages for a room from the database."""
    db = get_db()
    rows = db.execute(
        'SELECT * FROM messages WHERE room_key = ? AND deleted = 0 '
        'ORDER BY created_at DESC LIMIT ?',
        (room_key, limit),
    ).fetchall()
    rows = list(reversed(rows))

    messages = []
    for row in rows:
        m = dict(row)
        m['reactions'] = get_reactions_for_message(db, row['id'])
        messages.append(m)

    db.close()
    return messages


def save_message(msg):
    """Persist a message to the database."""
    db = get_db()
    db.execute(
        'INSERT INTO messages '
        '(id, room_type, room_key, sender_id, sender_name, avatar_seed, '
        ' content, message_type, file_url, file_name, reply_to_id, '
        ' reply_to_sender, reply_to_preview, edited, deleted, created_at) '
        'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        (
            msg['id'], msg['room_type'], msg['room_key'],
            msg['sender_id'], msg['sender_name'], msg['avatar_seed'],
            msg['content'], msg['message_type'], msg.get('file_url'),
            msg.get('file_name'), msg.get('reply_to_id'),
            msg.get('reply_to_sender'), msg.get('reply_to_preview'),
            0, 0, msg['created_at'],
        ),
    )
    db.commit()
    db.close()

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def private_room_key(uid1, uid2):
    """Deterministic room key for a pair of users."""
    return 'dm_' + '_'.join(sorted([uid1, uid2]))


def get_local_ip():
    """Detect the machine's LAN IP address."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(2)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


def allowed_file(filename):
    return '.' in filename and \
        filename.rsplit('.', 1)[1].lower() in Config.ALLOWED_EXTENSIONS


def broadcast_user_list():
    """Send the full online users list to everyone."""
    users = []
    seen_ids = set()
    for sid, info in online_users.items():
        if info['user_id'] not in seen_ids:
            seen_ids.add(info['user_id'])
            users.append({
                'user_id': info['user_id'],
                'username': info['username'],
                'avatar_seed': info['avatar_seed'],
                'status': info['status'],
            })
    socketio.emit('online_users', users, room='public')


def sanitize(text, max_len=5000):
    """Escape HTML and trim to max length."""
    if not text:
        return ''
    return str(escape(text[:max_len]))

# ---------------------------------------------------------------------------
# HTTP Routes
# ---------------------------------------------------------------------------

@app.route('/')
def index():
    if 'user_id' not in session:
        session.permanent = True
        session['user_id'] = str(uuid.uuid4())
        session['username'] = generate_random_name()
        session['avatar_seed'] = str(uuid.uuid4())[:8]

        db = get_db()
        db.execute(
            'INSERT OR IGNORE INTO users (id, username, avatar_seed) VALUES (?, ?, ?)',
            (session['user_id'], session['username'], session['avatar_seed']),
        )
        db.commit()
        db.close()

    return render_template('index.html')


@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file provided'}), 400

    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': 'Empty filename'}), 400

    if not allowed_file(file.filename):
        return jsonify({'error': 'File type not allowed'}), 400

    filename = secure_filename(file.filename)
    unique = f"{uuid.uuid4().hex[:10]}_{filename}"
    path = os.path.join(app.config['UPLOAD_FOLDER'], unique)
    os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
    file.save(path)

    ext = filename.rsplit('.', 1)[1].lower()
    is_image = ext in {'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'}

    return jsonify({
        'url': f'/static/uploads/{unique}',
        'filename': filename,
        'is_image': is_image,
    })

# ---------------------------------------------------------------------------
# SocketIO — Connection Lifecycle
# ---------------------------------------------------------------------------

@socketio.on('connect')
def on_connect():
    uid = session.get('user_id')
    uname = session.get('username')
    avatar = session.get('avatar_seed')

    if not uid:
        return False

    online_users[request.sid] = {
        'user_id': uid,
        'username': uname,
        'avatar_seed': avatar,
        'status': 'online',
        'joined_at': datetime.now().isoformat(),
    }
    user_sid_map[uid] = request.sid
    join_room('public')

    # Tell the client who they are
    emit('your_info', {
        'user_id': uid,
        'username': uname,
        'avatar_seed': avatar,
    })

    # Send public message history
    emit('message_history', {
        'room': 'public',
        'messages': load_messages('public'),
    })

    broadcast_user_list()

    # Announce to public
    emit('system_message', {
        'content': f'{uname} joined the chat',
        'timestamp': datetime.now().isoformat(),
    }, room='public', include_self=False)


@socketio.on('disconnect')
def on_disconnect():
    info = online_users.pop(request.sid, None)
    if not info:
        return

    uid = info['user_id']
    if user_sid_map.get(uid) == request.sid:
        user_sid_map.pop(uid, None)

    # Clean typing state
    for room in list(typing_state.keys()):
        typing_state[room].pop(uid, None)
        if not typing_state[room]:
            del typing_state[room]

    broadcast_user_list()

    socketio.emit('system_message', {
        'content': f'{info["username"]} left the chat',
        'timestamp': datetime.now().isoformat(),
    }, room='public')

# ---------------------------------------------------------------------------
# SocketIO — Public Messages
# ---------------------------------------------------------------------------

@socketio.on('send_message')
def on_send_message(data):
    info = online_users.get(request.sid)
    if not info:
        return

    content = sanitize(data.get('content', '').strip())
    file_url = data.get('file_url')
    if not content and not file_url:
        return

    room_key = data.get('room', 'public')
    room_type = 'public' if room_key == 'public' else 'private'

    reply_to_preview = data.get('reply_to_preview')
    if reply_to_preview:
        reply_to_preview = sanitize(reply_to_preview, 100)

    msg = {
        'id': str(uuid.uuid4()),
        'room_type': room_type,
        'room_key': room_key,
        'sender_id': info['user_id'],
        'sender_name': info['username'],
        'avatar_seed': info['avatar_seed'],
        'content': content,
        'message_type': data.get('message_type', 'text'),
        'file_url': file_url,
        'file_name': data.get('file_name'),
        'reply_to_id': data.get('reply_to_id'),
        'reply_to_sender': data.get('reply_to_sender'),
        'reply_to_preview': reply_to_preview,
        'edited': 0,
        'deleted': 0,
        'created_at': datetime.now().isoformat(),
        'reactions': {},
    }

    save_message(msg)

    if room_type == 'public':
        emit('new_message', msg, room='public')
    else:
        # Send to the private room
        emit('new_message', msg, room=room_key)
        # Also notify recipient if they are not in the room
        parts = room_key.replace('dm_', '').split('_')
        other_uid = parts[0] if parts[1] == info['user_id'] else parts[1]
        other_sid = user_sid_map.get(other_uid)
        if other_sid:
            emit('dm_notification', {
                'from_user_id': info['user_id'],
                'from_username': info['username'],
                'preview': content[:80] if content else '📎 File',
                'room_key': room_key,
            }, to=other_sid)

    # Clear typing
    if room_key in typing_state:
        typing_state[room_key].pop(info['user_id'], None)

# ---------------------------------------------------------------------------
# SocketIO — Private Messaging
# ---------------------------------------------------------------------------

@socketio.on('open_private_chat')
def on_open_private_chat(data):
    info = online_users.get(request.sid)
    if not info:
        return

    target_uid = data.get('user_id')
    if not target_uid or target_uid == info['user_id']:
        return

    room = private_room_key(info['user_id'], target_uid)
    join_room(room)

    # Also make the other user join the room if they're online
    target_sid = user_sid_map.get(target_uid)
    if target_sid:
        join_room(room, sid=target_sid)

    emit('message_history', {
        'room': room,
        'messages': load_messages(room),
    })

# ---------------------------------------------------------------------------
# SocketIO — Typing Indicators
# ---------------------------------------------------------------------------

@socketio.on('typing')
def on_typing(data):
    info = online_users.get(request.sid)
    if not info:
        return

    room = data.get('room', 'public')
    if room not in typing_state:
        typing_state[room] = {}
    typing_state[room][info['user_id']] = info['username']

    emit('user_typing', {
        'user_id': info['user_id'],
        'username': info['username'],
        'room': room,
    }, room=room, include_self=False)


@socketio.on('stop_typing')
def on_stop_typing(data):
    info = online_users.get(request.sid)
    if not info:
        return

    room = data.get('room', 'public')
    if room in typing_state:
        typing_state[room].pop(info['user_id'], None)

    emit('user_stop_typing', {
        'user_id': info['user_id'],
        'room': room,
    }, room=room, include_self=False)

# ---------------------------------------------------------------------------
# SocketIO — Message Operations
# ---------------------------------------------------------------------------

@socketio.on('edit_message')
def on_edit_message(data):
    info = online_users.get(request.sid)
    if not info:
        return

    msg_id = data.get('message_id')
    new_content = sanitize(data.get('content', '').strip())
    if not msg_id or not new_content:
        return

    db = get_db()
    row = db.execute('SELECT * FROM messages WHERE id = ?', (msg_id,)).fetchone()
    if not row or row['sender_id'] != info['user_id']:
        db.close()
        return

    db.execute(
        'UPDATE messages SET content = ?, edited = 1 WHERE id = ?',
        (new_content, msg_id),
    )
    db.commit()
    db.close()

    target_room = row['room_key'] if row['room_key'] != 'public' else 'public'
    emit('message_edited', {
        'message_id': msg_id,
        'content': new_content,
        'room': row['room_key'],
    }, room=target_room)


@socketio.on('delete_message')
def on_delete_message(data):
    info = online_users.get(request.sid)
    if not info:
        return

    msg_id = data.get('message_id')
    if not msg_id:
        return

    db = get_db()
    row = db.execute('SELECT * FROM messages WHERE id = ?', (msg_id,)).fetchone()
    if not row or row['sender_id'] != info['user_id']:
        db.close()
        return

    db.execute('UPDATE messages SET deleted = 1 WHERE id = ?', (msg_id,))
    db.commit()
    db.close()

    target_room = row['room_key'] if row['room_key'] != 'public' else 'public'
    emit('message_deleted', {
        'message_id': msg_id,
        'room': row['room_key'],
    }, room=target_room)


@socketio.on('react_message')
def on_react_message(data):
    info = online_users.get(request.sid)
    if not info:
        return

    msg_id = data.get('message_id')
    emoji = data.get('emoji')
    if not msg_id or not emoji:
        return

    db = get_db()
    row = db.execute('SELECT * FROM messages WHERE id = ?', (msg_id,)).fetchone()
    if not row:
        db.close()
        return

    # Toggle reaction
    existing = db.execute(
        'SELECT id FROM reactions WHERE message_id = ? AND emoji = ? AND user_id = ?',
        (msg_id, emoji, info['user_id']),
    ).fetchone()

    if existing:
        db.execute('DELETE FROM reactions WHERE id = ?', (existing['id'],))
    else:
        db.execute(
            'INSERT INTO reactions (message_id, emoji, username, user_id) VALUES (?, ?, ?, ?)',
            (msg_id, emoji, info['username'], info['user_id']),
        )

    db.commit()
    reactions = get_reactions_for_message(db, msg_id)
    db.close()

    target_room = row['room_key'] if row['room_key'] != 'public' else 'public'
    emit('message_reacted', {
        'message_id': msg_id,
        'reactions': reactions,
        'room': row['room_key'],
    }, room=target_room)

# ---------------------------------------------------------------------------
# SocketIO — User Settings
# ---------------------------------------------------------------------------

@socketio.on('change_username')
def on_change_username(data):
    info = online_users.get(request.sid)
    if not info:
        return

    new_name = sanitize(data.get('username', '').strip(), 30)
    if not new_name or len(new_name) < 2:
        return

    # Check uniqueness among online users
    for sid, u in online_users.items():
        if u['username'].lower() == new_name.lower() and sid != request.sid:
            emit('error', {'message': 'Username already taken'})
            return

    old_name = info['username']
    info['username'] = new_name
    session['username'] = new_name

    # Update DB
    db = get_db()
    db.execute(
        'UPDATE users SET username = ? WHERE id = ?',
        (new_name, info['user_id']),
    )
    db.commit()
    db.close()

    emit('your_info', {
        'user_id': info['user_id'],
        'username': new_name,
        'avatar_seed': info['avatar_seed'],
    })

    broadcast_user_list()

    emit('system_message', {
        'content': f'{old_name} is now known as {new_name}',
        'timestamp': datetime.now().isoformat(),
    }, room='public')


@socketio.on('set_status')
def on_set_status(data):
    info = online_users.get(request.sid)
    if not info:
        return

    status = data.get('status', 'online')
    if status not in ('online', 'away', 'busy', 'invisible'):
        return

    info['status'] = status
    broadcast_user_list()

# ---------------------------------------------------------------------------
# Server Entry Point
# ---------------------------------------------------------------------------

def print_banner(ip, port):
    """Print a startup banner with connection information."""
    url = f"http://{ip}:{port}"
    local = f"http://localhost:{port}"
    print()
    print("  +====================================================+")
    print("  |                                                      |")
    print("  |         RECONNECT CHAT - TCP Chat Server v1.0        |")
    print("  |                                                      |")
    print("  +====================================================+")
    print(f"  |  Network URL : {url:<39}|")
    print(f"  |  Local URL   : {local:<39}|")
    print("  +====================================================+")
    print("  |                                                      |")
    print("  |  Share this URL with anyone on your network:         |")
    print(f"  |    >>> {url:<47}|")
    print("  |                                                      |")
    print("  |  Open the above URL in any browser to connect.       |")
    print("  |  Each user gets a random name automatically.         |")
    print("  |                                                      |")
    print("  +====================================================+")
    print()


if __name__ == '__main__':
    init_db()
    os.makedirs(Config.UPLOAD_FOLDER, exist_ok=True)

    ip = get_local_ip()
    port = Config.PORT

    print_banner(ip, port)

    socketio.run(
        app,
        host='0.0.0.0',
        port=port,
        debug=False,
        use_reloader=False,
        log_output=True,
    )
