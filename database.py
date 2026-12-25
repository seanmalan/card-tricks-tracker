import sqlite3
import os
import secrets
from datetime import date, timedelta

from werkzeug.security import check_password_hash, generate_password_hash


def get_db_path():
    # In Docker, DATA_DIR is set to a mounted volume (e.g. /data)
    # For local desktop use, falls back to ~/.card_tricks_tracker
    data_dir = os.environ.get("DATA_DIR")
    if not data_dir:
        data_dir = os.path.join(os.path.expanduser("~"), ".card_tricks_tracker")
    os.makedirs(data_dir, exist_ok=True)
    return os.path.join(data_dir, "tricks.db")


def get_connection():
    conn = sqlite3.connect(get_db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    conn = get_connection()
    c = conn.cursor()

    c.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            duration_mins INTEGER DEFAULT 0,
            title TEXT NOT NULL DEFAULT 'Practice Session',
            focus TEXT DEFAULT '',
            moves_practiced TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            rating INTEGER DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)

    c.execute("""
        CREATE TABLE IF NOT EXISTS moves (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            category TEXT DEFAULT 'Other',
            level TEXT DEFAULT 'beginner',
            source TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            rating INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    c.execute("""
        CREATE TABLE IF NOT EXISTS tricks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT DEFAULT 'Trick',
            status TEXT DEFAULT 'learning',
            moves_used TEXT DEFAULT '',
            source TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            link TEXT DEFAULT '',
            rating INTEGER DEFAULT 0,
            last_practiced TEXT,
            practice_count INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    c.execute("""
        CREATE TABLE IF NOT EXISTS session_moves (
            session_id INTEGER NOT NULL,
            move_id INTEGER NOT NULL,
            PRIMARY KEY (session_id, move_id),
            FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
            FOREIGN KEY (move_id) REFERENCES moves(id) ON DELETE CASCADE
        )
    """)

    c.execute("""
        CREATE TABLE IF NOT EXISTS session_tricks (
            session_id INTEGER NOT NULL,
            trick_id INTEGER NOT NULL,
            PRIMARY KEY (session_id, trick_id),
            FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
            FOREIGN KEY (trick_id) REFERENCES tricks(id) ON DELETE CASCADE
        )
    """)

    c.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)

    # Per-user ownership on all data tables. Rows from before accounts
    # existed keep user_id NULL until the first user is created, which
    # claims them (see create_user).
    for table in ("sessions", "moves", "tricks"):
        try:
            c.execute(
                f"ALTER TABLE {table} ADD COLUMN user_id INTEGER REFERENCES users(id)"
            )
        except sqlite3.OperationalError:
            pass

    # Settings become per-user (PK includes user_id). Rebuild the legacy
    # single-user table in place if this DB predates accounts.
    c.execute(
        """
        CREATE TABLE IF NOT EXISTS settings (
            user_id INTEGER,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            PRIMARY KEY (user_id, key)
        )
        """
    )
    settings_cols = [r[1] for r in c.execute("PRAGMA table_info(settings)").fetchall()]
    if "user_id" not in settings_cols:
        c.execute("ALTER TABLE settings RENAME TO settings_legacy")
        c.execute(
            """
            CREATE TABLE settings (
                user_id INTEGER,
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (user_id, key)
            )
            """
        )
        c.execute(
            "INSERT OR IGNORE INTO settings (user_id, key, value) "
            "SELECT NULL, key, value FROM settings_legacy"
        )
        c.execute("DROP TABLE settings_legacy")

    # Default brush-up window. Exists-check rather than INSERT OR IGNORE:
    # NULL user_id rows are distinct to SQLite's unique index, so OR IGNORE
    # would add a duplicate when a legacy (NULL) row already exists.
    c.execute(
        "INSERT INTO settings (user_id, key, value) "
        "SELECT NULL, 'brush_up_days', '14' "
        "WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'brush_up_days')"
    )

    # Migrate: add last_practiced and practice_count to moves if not present
    for col, definition in [("last_practiced", "TEXT"), ("practice_count", "INTEGER DEFAULT 0")]:
        try:
            c.execute(f"ALTER TABLE moves ADD COLUMN {col} {definition}")
        except sqlite3.OperationalError:
            pass

    # Backfill: rows that pre-date the migration above have NULL practice_count.
    c.execute("UPDATE moves SET practice_count = 0 WHERE practice_count IS NULL")

    # Soft-delete columns. Active rows have deleted_at IS NULL.
    for table in ("sessions", "moves", "tricks"):
        try:
            c.execute(f"ALTER TABLE {table} ADD COLUMN deleted_at TEXT")
        except sqlite3.OperationalError:
            pass

    # method column on tricks: 'self_working' | 'mnemonics' | 'fluffy' | ''
    try:
        c.execute("ALTER TABLE tricks ADD COLUMN method TEXT DEFAULT ''")
    except sqlite3.OperationalError:
        pass

    # difficulty column on moves: 'easy' | 'medium' | 'difficult' | ''
    try:
        c.execute("ALTER TABLE moves ADD COLUMN difficulty TEXT DEFAULT ''")
    except sqlite3.OperationalError:
        pass

    # difficulty column on tricks: 'easy' | 'medium' | 'difficult' | ''
    try:
        c.execute("ALTER TABLE tricks ADD COLUMN difficulty TEXT DEFAULT ''")
    except sqlite3.OperationalError:
        pass

    # dashboard_include: whether to show in the dashboard in-progress lists
    for table in ("moves", "tricks"):
        try:
            c.execute(f"ALTER TABLE {table} ADD COLUMN dashboard_include INTEGER DEFAULT 1")
        except sqlite3.OperationalError:
            pass

    # Reps done in a session, applied to every move/trick it links. Sessions
    # that pre-date this column count as one rep each.
    try:
        c.execute("ALTER TABLE sessions ADD COLUMN reps INTEGER NOT NULL DEFAULT 1")
    except sqlite3.OperationalError:
        pass

    conn.commit()
    conn.close()


# ---- HELPERS ----

def row_to_dict(row):
    return dict(row) if row else None

def rows_to_list(rows):
    return [dict(r) for r in rows]


# ---- SECRET KEY (session cookie signing) ----

def get_or_create_secret_key():
    """A stable per-data-dir key so login sessions survive restarts. Lives
    next to the database, never exported."""
    path = os.path.join(os.path.dirname(get_db_path()), "secret_key")
    try:
        with open(path, "r", encoding="utf-8") as f:
            key = f.read().strip()
            if key:
                return key
    except FileNotFoundError:
        pass
    key = secrets.token_hex(32)
    with open(path, "w", encoding="utf-8") as f:
        f.write(key)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return key


# ---- USERS ----

def create_user(username, password):
    """Create an account. The FIRST user in a database claims all rows that
    pre-date accounts (user_id NULL), so existing data becomes theirs.
    Returns the new user id, or None if the username is taken."""
    username = (username or "").strip()
    if not username:
        raise ValueError("Username is required")
    if not password or len(password) < 6:
        raise ValueError("Password must be at least 6 characters")
    conn = get_connection()
    c = conn.cursor()
    n_users = c.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]
    exists = c.execute(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE", (username,)
    ).fetchone()
    if exists:
        conn.close()
        return None
    c.execute(
        "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
        (username, generate_password_hash(password), date.today().isoformat()),
    )
    user_id = c.lastrowid
    if n_users == 0:
        # First user: adopt all pre-account rows. Settings first drop
        # duplicate NULL rows per key (SQLite treats NULLs as distinct, so
        # legacy duplicates can exist) keeping the newest per key.
        c.execute(
            "DELETE FROM settings WHERE user_id IS NULL AND rowid NOT IN "
            "(SELECT MAX(rowid) FROM settings WHERE user_id IS NULL GROUP BY key)"
        )
        for table in ("sessions", "moves", "tricks"):
            c.execute(f"UPDATE {table} SET user_id = ? WHERE user_id IS NULL", (user_id,))
        c.execute("UPDATE settings SET user_id = ? WHERE user_id IS NULL", (user_id,))
    c.execute(
        "INSERT OR IGNORE INTO settings (user_id, key, value) VALUES (?, 'brush_up_days', '14')",
        (user_id,),
    )
    conn.commit()
    conn.close()
    return user_id


def ensure_user(username):
    """Make sure `username` exists (used by desktop auto-login mode, which
    has no way to type a password). Creates it with a random unguessable
    password if missing. Returns the user id."""
    username = (username or "").strip()
    if not username:
        raise ValueError("Username is required")
    conn = get_connection()
    row = conn.execute(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE", (username,)
    ).fetchone()
    if row:
        conn.close()
        return row["id"]
    conn.close()
    return create_user(username, secrets.token_urlsafe(24))


def verify_user(username, password):
    """Return the user dict if the credentials match, else None. A wrong
    username costs the same as a wrong password (single combined query)."""
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM users WHERE username = ? COLLATE NOCASE",
        ((username or "").strip(),),
    ).fetchone()
    conn.close()
    if row is None:
        # Burn roughly the same time as a hash check so timing can't reveal
        # whether the username exists.
        check_password_hash(
            generate_password_hash("timing-equaliser"), password or ""
        )
        return None
    if not check_password_hash(row["password_hash"], password or ""):
        return None
    return dict(row)


def get_user(user_id):
    conn = get_connection()
    row = conn.execute("SELECT id, username, created_at FROM users WHERE id = ?", (user_id,)).fetchone()
    conn.close()
    return dict(row) if row else None


def get_user_by_username(username):
    conn = get_connection()
    row = conn.execute(
        "SELECT id, username, created_at FROM users WHERE username = ? COLLATE NOCASE",
        ((username or "").strip(),),
    ).fetchone()
    conn.close()
    return dict(row) if row else None


def change_password(user_id, current_password, new_password):
    """Returns True on success, False if the current password is wrong."""
    if not new_password or len(new_password) < 6:
        raise ValueError("New password must be at least 6 characters")
    conn = get_connection()
    row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        conn.close()
        return False
    if not check_password_hash(row["password_hash"], current_password or ""):
        conn.close()
        return False
    conn.execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        (generate_password_hash(new_password), user_id),
    )
    conn.commit()
    conn.close()
    return True


# ---- SETTINGS ----

def get_all_settings(user_id):
    conn = get_connection()
    rows = conn.execute(
        "SELECT key, value FROM settings WHERE user_id = ?", (user_id,)
    ).fetchall()
    conn.close()
    return {r["key"]: r["value"] for r in rows}

def set_setting(user_id, key, value):
    conn = get_connection()
    conn.execute(
        "INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, ?, ?)",
        (user_id, key, str(value)),
    )
    conn.commit()
    conn.close()


# ---- SESSIONS ----

def get_sessions(user_id):
    """Active sessions only. Linked moves/tricks include soft-deleted ones so
    historical session views don't lose context."""
    conn = get_connection()
    rows = conn.execute(
        "SELECT * FROM sessions WHERE deleted_at IS NULL AND user_id = ? ORDER BY date DESC, id DESC",
        (user_id,),
    ).fetchall()

    moves_by_session = {}
    for r in conn.execute(
        "SELECT sm.session_id, m.id, m.name, m.category "
        "FROM session_moves sm JOIN moves m ON m.id = sm.move_id WHERE m.user_id = ?",
        (user_id,),
    ).fetchall():
        moves_by_session.setdefault(r["session_id"], []).append(
            {"id": r["id"], "name": r["name"], "category": r["category"]}
        )

    tricks_by_session = {}
    for r in conn.execute(
        "SELECT st.session_id, t.id, t.name, t.status "
        "FROM session_tricks st JOIN tricks t ON t.id = st.trick_id WHERE t.user_id = ?",
        (user_id,),
    ).fetchall():
        tricks_by_session.setdefault(r["session_id"], []).append(
            {"id": r["id"], "name": r["name"], "status": r["status"]}
        )

    result = []
    for row in rows:
        s = dict(row)
        s["linked_moves"] = moves_by_session.get(s["id"], [])
        s["linked_tricks"] = tricks_by_session.get(s["id"], [])
        result.append(s)
    conn.close()
    return result

def get_session(user_id, session_id):
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (session_id, user_id),
    ).fetchone()
    if not row:
        conn.close()
        return None
    s = dict(row)
    s["linked_moves"] = rows_to_list(conn.execute(
        "SELECT m.id, m.name, m.category FROM moves m "
        "JOIN session_moves sm ON m.id = sm.move_id WHERE sm.session_id = ? AND m.user_id = ?",
        (session_id, user_id),
    ).fetchall())
    s["linked_tricks"] = rows_to_list(conn.execute(
        "SELECT t.id, t.name, t.status FROM tricks t "
        "JOIN session_tricks st ON t.id = st.trick_id WHERE st.session_id = ? AND t.user_id = ?",
        (session_id, user_id),
    ).fetchall())
    conn.close()
    return s


MAX_REPS = 9999


def _parse_reps(value, default=1):
    """Reps for a session: a whole number from 1 to MAX_REPS."""
    if value is None or value == "":
        return default
    if isinstance(value, bool) or (isinstance(value, float) and not value.is_integer()):
        raise ValueError("Reps must be a whole number")
    try:
        reps = int(value)
    except (TypeError, ValueError):
        raise ValueError("Reps must be a whole number")
    if not 1 <= reps <= MAX_REPS:
        raise ValueError(f"Reps must be between 1 and {MAX_REPS}")
    return reps


def create_session(user_id, data):
    """Insert a session and return its id with the linked-items dict."""
    reps = _parse_reps(data.get("reps"))
    conn = get_connection()
    today = date.today().isoformat()
    session_date = data["date"]
    c = conn.cursor()
    c.execute(
        "INSERT INTO sessions (date, duration_mins, title, focus, notes, rating, reps, created_at, user_id) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            session_date,
            data.get("duration", 0),
            data.get("title") or "Practice Session",
            data.get("focus", ""),
            data.get("notes", ""),
            data.get("rating", 0),
            reps,
            today,
            user_id,
        ),
    )
    session_id = c.lastrowid

    # Only link items this user owns (silently drop any other ids).
    def _owned_ids(table, ids):
        if not ids:
            return []
        marks = ",".join("?" * len(ids))
        return [r[0] for r in c.execute(
            f"SELECT id FROM {table} WHERE id IN ({marks}) AND user_id = ?", (*ids, user_id)
        ).fetchall()]

    move_ids = _owned_ids("moves", data.get("move_ids", []))
    trick_ids = _owned_ids("tricks", data.get("trick_ids", []))

    # last_practiced uses the session's date so backfilled sessions don't
    # falsely reset the brush-up clock to today.
    for move_id in move_ids:
        c.execute("INSERT OR IGNORE INTO session_moves (session_id, move_id) VALUES (?, ?)", (session_id, move_id))
        c.execute(
            "UPDATE moves SET "
            "last_practiced = CASE WHEN last_practiced IS NULL OR last_practiced < ? THEN ? ELSE last_practiced END, "
            "practice_count = practice_count + 1 "
            "WHERE id = ? AND user_id = ?",
            (session_date, session_date, move_id, user_id),
        )

    for trick_id in trick_ids:
        c.execute("INSERT OR IGNORE INTO session_tricks (session_id, trick_id) VALUES (?, ?)", (session_id, trick_id))
        c.execute(
            "UPDATE tricks SET "
            "last_practiced = CASE WHEN last_practiced IS NULL OR last_practiced < ? THEN ? ELSE last_practiced END, "
            "practice_count = practice_count + 1 "
            "WHERE id = ? AND user_id = ?",
            (session_date, session_date, trick_id, user_id),
        )

    conn.commit()
    conn.close()
    return session_id


def update_session(user_id, session_id, data):
    """Edit a session's date/duration/title/focus/notes/rating/reps in place.

    Linked moves/tricks are not editable here (delete + re-create the session
    if you want to change those). If the date changes, last_practiced for any
    linked move/trick is rebuilt from the surviving sessions.
    """
    conn = get_connection()
    c = conn.cursor()
    existing = c.execute(
        "SELECT date, reps FROM sessions WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (session_id, user_id),
    ).fetchone()
    if not existing:
        conn.close()
        return False

    old_date = existing["date"]
    new_date = data.get("date") or old_date
    # Callers that don't send reps keep the session's current count.
    try:
        reps = _parse_reps(data.get("reps"), default=existing["reps"])
    except ValueError:
        conn.close()
        raise
    c.execute(
        "UPDATE sessions SET date=?, duration_mins=?, title=?, focus=?, notes=?, rating=?, reps=? WHERE id=?",
        (
            new_date,
            data.get("duration", 0),
            (data.get("title") or "Practice Session"),
            data.get("focus", ""),
            data.get("notes", ""),
            data.get("rating", 0),
            reps,
            session_id,
        ),
    )

    if new_date != old_date:
        # Refresh last_practiced for everything this session is linked to.
        move_ids = [r[0] for r in c.execute(
            "SELECT move_id FROM session_moves WHERE session_id = ?", (session_id,)
        ).fetchall()]
        trick_ids = [r[0] for r in c.execute(
            "SELECT trick_id FROM session_tricks WHERE session_id = ?", (session_id,)
        ).fetchall()]
        for mid in move_ids:
            _refresh_move_last_practiced(c, mid)
        for tid in trick_ids:
            _refresh_trick_last_practiced(c, tid)

    conn.commit()
    conn.close()
    return True


def _refresh_move_last_practiced(c, move_id):
    latest = c.execute(
        "SELECT MAX(s.date) AS d FROM sessions s "
        "JOIN session_moves sm ON sm.session_id = s.id "
        "WHERE sm.move_id = ? AND s.deleted_at IS NULL",
        (move_id,),
    ).fetchone()
    c.execute("UPDATE moves SET last_practiced = ? WHERE id = ?", (latest["d"], move_id))


def _refresh_trick_last_practiced(c, trick_id):
    latest = c.execute(
        "SELECT MAX(s.date) AS d FROM sessions s "
        "JOIN session_tricks st ON st.session_id = s.id "
        "WHERE st.trick_id = ? AND s.deleted_at IS NULL",
        (trick_id,),
    ).fetchone()
    c.execute("UPDATE tricks SET last_practiced = ? WHERE id = ?", (latest["d"], trick_id))


def delete_session(user_id, session_id):
    """Soft-delete: marks the session as deleted, keeps history. Reverses
    practice_count and recomputes last_practiced for linked items."""
    conn = get_connection()

    sess = conn.execute(
        "SELECT date FROM sessions WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (session_id, user_id),
    ).fetchone()
    if not sess:
        conn.close()
        return
    session_date = sess["date"]

    move_ids = [r[0] for r in conn.execute(
        "SELECT move_id FROM session_moves WHERE session_id = ?", (session_id,)
    ).fetchall()]
    trick_ids = [r[0] for r in conn.execute(
        "SELECT trick_id FROM session_tricks WHERE session_id = ?", (session_id,)
    ).fetchall()]

    today = date.today().isoformat()
    conn.execute(
        "UPDATE sessions SET deleted_at = ? WHERE id = ?",
        (today, session_id),
    )

    c = conn.cursor()
    # Only adjust last_practiced when the deleted session's date matches the
    # currently stored value — that way a later session or out-of-band practice
    # mark on legacy data isn't clobbered.
    for mid in move_ids:
        c.execute("UPDATE moves SET practice_count = MAX(0, practice_count - 1) WHERE id = ?", (mid,))
        row = c.execute("SELECT last_practiced FROM moves WHERE id = ?", (mid,)).fetchone()
        if row and row["last_practiced"] == session_date:
            _refresh_move_last_practiced(c, mid)

    for tid in trick_ids:
        c.execute("UPDATE tricks SET practice_count = MAX(0, practice_count - 1) WHERE id = ?", (tid,))
        row = c.execute("SELECT last_practiced FROM tricks WHERE id = ?", (tid,)).fetchone()
        if row and row["last_practiced"] == session_date:
            _refresh_trick_last_practiced(c, tid)

    conn.commit()
    conn.close()


def restore_session(user_id, session_id):
    """Undo a soft-delete and bring practice_count / last_practiced back."""
    conn = get_connection()
    c = conn.cursor()
    sess = c.execute(
        "SELECT date FROM sessions WHERE id = ? AND deleted_at IS NOT NULL AND user_id = ?",
        (session_id, user_id),
    ).fetchone()
    if not sess:
        conn.close()
        return False
    session_date = sess["date"]
    c.execute("UPDATE sessions SET deleted_at = NULL WHERE id = ?", (session_id,))

    move_ids = [r[0] for r in c.execute(
        "SELECT move_id FROM session_moves WHERE session_id = ?", (session_id,)
    ).fetchall()]
    trick_ids = [r[0] for r in c.execute(
        "SELECT trick_id FROM session_tricks WHERE session_id = ?", (session_id,)
    ).fetchall()]

    for mid in move_ids:
        c.execute("UPDATE moves SET practice_count = practice_count + 1 WHERE id = ?", (mid,))
        c.execute(
            "UPDATE moves SET last_practiced = ? "
            "WHERE id = ? AND (last_practiced IS NULL OR last_practiced < ?)",
            (session_date, mid, session_date),
        )

    for tid in trick_ids:
        c.execute("UPDATE tricks SET practice_count = practice_count + 1 WHERE id = ?", (tid,))
        c.execute(
            "UPDATE tricks SET last_practiced = ? "
            "WHERE id = ? AND (last_practiced IS NULL OR last_practiced < ?)",
            (session_date, tid, session_date),
        )

    conn.commit()
    conn.close()
    return True


# ---- MOVES ----

# Total reps for a move/trick: the reps of every live session that links it.
_MOVE_REPS = (
    "COALESCE((SELECT SUM(s.reps) FROM session_moves sm JOIN sessions s ON s.id = sm.session_id "
    "WHERE sm.move_id = moves.id AND s.deleted_at IS NULL), 0) AS rep_count"
)
_TRICK_REPS = (
    "COALESCE((SELECT SUM(s.reps) FROM session_tricks st JOIN sessions s ON s.id = st.session_id "
    "WHERE st.trick_id = tricks.id AND s.deleted_at IS NULL), 0) AS rep_count"
)


def get_moves(user_id):
    conn = get_connection()
    rows = conn.execute(
        f"SELECT moves.*, {_MOVE_REPS} FROM moves WHERE deleted_at IS NULL AND user_id = ? ORDER BY name ASC",
        (user_id,),
    ).fetchall()
    conn.close()
    return rows_to_list(rows)

VALID_DIFFICULTIES = {"", "easy", "medium", "difficult"}

def _normalise_difficulty(value):
    v = (value or "").strip().lower()
    return v if v in VALID_DIFFICULTIES else ""

def upsert_move(user_id, data):
    """Returns the move id, or None if updating a move this user doesn't own."""
    conn = get_connection()
    now = date.today().isoformat()
    difficulty = _normalise_difficulty(data.get("difficulty", ""))
    if data.get("id"):
        cur = conn.execute(
            "UPDATE moves SET name=?, category=?, level=?, source=?, notes=?, rating=?, difficulty=?, updated_at=? "
            "WHERE id=? AND user_id=?",
            (data["name"], data.get("category","Other"), data.get("level","beginner"),
             data.get("source",""), data.get("notes",""), data.get("rating",0),
             difficulty, now, data["id"], user_id),
        )
        if cur.rowcount == 0:
            conn.close()
            return None
        move_id = data["id"]
    else:
        c = conn.cursor()
        c.execute(
            "INSERT INTO moves (name, category, level, source, notes, rating, difficulty, created_at, updated_at, user_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (data["name"], data.get("category","Other"), data.get("level","beginner"),
             data.get("source",""), data.get("notes",""), data.get("rating",0),
             difficulty, now, now, user_id),
        )
        move_id = c.lastrowid
    conn.commit()
    conn.close()
    return move_id

def delete_move(user_id, move_id):
    """Soft-delete the move (keeps existing session links intact)."""
    conn = get_connection()
    today = date.today().isoformat()
    conn.execute(
        "UPDATE moves SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (today, move_id, user_id),
    )
    conn.commit()
    conn.close()

def restore_move(user_id, move_id):
    conn = get_connection()
    cur = conn.execute(
        "UPDATE moves SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL AND user_id = ?",
        (move_id, user_id),
    )
    n = cur.rowcount
    conn.commit()
    conn.close()
    return n > 0

def purge_move(user_id, move_id):
    """Permanently remove a soft-deleted move and its session links."""
    conn = get_connection()
    cur = conn.execute(
        "DELETE FROM moves WHERE id = ? AND deleted_at IS NOT NULL AND user_id = ?",
        (move_id, user_id),
    )
    n = cur.rowcount
    conn.commit()
    conn.close()
    return n > 0

def set_move_dashboard_include(user_id, move_id, include):
    conn = get_connection()
    conn.execute(
        "UPDATE moves SET dashboard_include = ? WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (1 if include else 0, move_id, user_id),
    )
    conn.commit()
    conn.close()


# ---- TRICKS ----

def get_tricks(user_id):
    conn = get_connection()
    rows = conn.execute(
        f"SELECT tricks.*, {_TRICK_REPS} FROM tricks WHERE deleted_at IS NULL AND user_id = ? ORDER BY name ASC",
        (user_id,),
    ).fetchall()
    conn.close()
    return rows_to_list(rows)

VALID_METHODS = {"", "self_working", "mnemonics", "fluffy", "knucklebusters"}

def _normalise_method(value):
    v = (value or "").strip().lower().replace("-", "_").replace(" ", "_")
    return v if v in VALID_METHODS else ""

def upsert_trick(user_id, data):
    """Returns the trick id, or None if updating a trick this user doesn't own."""
    conn = get_connection()
    now = date.today().isoformat()
    method = _normalise_method(data.get("method", ""))
    difficulty = _normalise_difficulty(data.get("difficulty", ""))
    if data.get("id"):
        cur = conn.execute(
            "UPDATE tricks SET name=?, type=?, status=?, moves_used=?, source=?, notes=?, link=?, rating=?, method=?, difficulty=?, updated_at=? "
            "WHERE id=? AND user_id=?",
            (data["name"], data.get("type","Trick"), data.get("status","learning"),
             data.get("moves_used",""), data.get("source",""), data.get("notes",""),
             data.get("link",""), data.get("rating",0), method, difficulty, now, data["id"], user_id),
        )
        if cur.rowcount == 0:
            conn.close()
            return None
        trick_id = data["id"]
    else:
        c = conn.cursor()
        c.execute(
            "INSERT INTO tricks (name, type, status, moves_used, source, notes, link, rating, method, difficulty, created_at, updated_at, user_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (data["name"], data.get("type","Trick"), data.get("status","learning"),
             data.get("moves_used",""), data.get("source",""), data.get("notes",""),
             data.get("link",""), data.get("rating",0), method, difficulty, now, now, user_id),
        )
        trick_id = c.lastrowid
    conn.commit()
    conn.close()
    return trick_id

def mark_trick_practiced(user_id, trick_id):
    """Quick-log a practice for this trick by inserting a synthetic session
    (title 'Quick practice', duration 0). Idempotent within a single day —
    clicking the button twice on the same date does nothing the second time.

    Returns the session id if a session was created, or None if today already
    had one for this trick.
    """
    conn = get_connection()
    today = date.today().isoformat()
    c = conn.cursor()

    trick = c.execute(
        "SELECT id FROM tricks WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (trick_id, user_id),
    ).fetchone()
    if not trick:
        conn.close()
        return None

    existing = c.execute(
        "SELECT s.id FROM sessions s "
        "JOIN session_tricks st ON st.session_id = s.id "
        "WHERE st.trick_id = ? AND s.date = ? AND s.title = 'Quick practice' AND s.deleted_at IS NULL AND s.user_id = ?",
        (trick_id, today, user_id),
    ).fetchone()
    if existing:
        conn.close()
        return None

    c.execute(
        "INSERT INTO sessions (date, duration_mins, title, focus, notes, rating, created_at, user_id) "
        "VALUES (?, 0, 'Quick practice', '', 'Logged via ✓ Practiced Today', 0, ?, ?)",
        (today, today, user_id),
    )
    session_id = c.lastrowid
    c.execute(
        "INSERT INTO session_tricks (session_id, trick_id) VALUES (?, ?)",
        (session_id, trick_id),
    )
    c.execute(
        "UPDATE tricks SET "
        "last_practiced = CASE WHEN last_practiced IS NULL OR last_practiced < ? THEN ? ELSE last_practiced END, "
        "practice_count = practice_count + 1, "
        "updated_at = ? "
        "WHERE id = ? AND user_id = ?",
        (today, today, today, trick_id, user_id),
    )
    conn.commit()
    conn.close()
    return session_id

def delete_trick(user_id, trick_id):
    """Soft-delete the trick (keeps existing session links intact)."""
    conn = get_connection()
    today = date.today().isoformat()
    conn.execute(
        "UPDATE tricks SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (today, trick_id, user_id),
    )
    conn.commit()
    conn.close()

def restore_trick(user_id, trick_id):
    conn = get_connection()
    cur = conn.execute(
        "UPDATE tricks SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL AND user_id = ?",
        (trick_id, user_id),
    )
    n = cur.rowcount
    conn.commit()
    conn.close()
    return n > 0

def purge_trick(user_id, trick_id):
    """Permanently remove a soft-deleted trick and its session links."""
    conn = get_connection()
    cur = conn.execute(
        "DELETE FROM tricks WHERE id = ? AND deleted_at IS NOT NULL AND user_id = ?",
        (trick_id, user_id),
    )
    n = cur.rowcount
    conn.commit()
    conn.close()
    return n > 0

def set_trick_dashboard_include(user_id, trick_id, include):
    conn = get_connection()
    conn.execute(
        "UPDATE tricks SET dashboard_include = ? WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (1 if include else 0, trick_id, user_id),
    )
    conn.commit()
    conn.close()


# ---- TRASH / RESTORE ----

def get_deleted_items(user_id):
    """Everything currently soft-deleted, grouped by type."""
    conn = get_connection()
    sessions = rows_to_list(conn.execute(
        "SELECT id, date, title, deleted_at FROM sessions "
        "WHERE deleted_at IS NOT NULL AND user_id = ? ORDER BY deleted_at DESC LIMIT 50",
        (user_id,),
    ).fetchall())
    moves = rows_to_list(conn.execute(
        "SELECT id, name, category, deleted_at FROM moves "
        "WHERE deleted_at IS NOT NULL AND user_id = ? ORDER BY deleted_at DESC LIMIT 50",
        (user_id,),
    ).fetchall())
    tricks = rows_to_list(conn.execute(
        "SELECT id, name, type, deleted_at FROM tricks "
        "WHERE deleted_at IS NOT NULL AND user_id = ? ORDER BY deleted_at DESC LIMIT 50",
        (user_id,),
    ).fetchall())
    conn.close()
    return {"sessions": sessions, "moves": moves, "tricks": tricks}


# ---- HISTORY (per-item) ----

def get_move_history(user_id, move_id):
    conn = get_connection()
    move = conn.execute(
        "SELECT * FROM moves WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (move_id, user_id),
    ).fetchone()
    if not move:
        conn.close()
        return None
    sessions = rows_to_list(conn.execute(
        "SELECT s.id, s.date, s.title, s.duration_mins, s.rating, s.reps "
        "FROM sessions s JOIN session_moves sm ON sm.session_id = s.id "
        "WHERE sm.move_id = ? AND s.deleted_at IS NULL AND s.user_id = ? "
        "ORDER BY s.date DESC, s.id DESC",
        (move_id, user_id),
    ).fetchall())
    conn.close()
    return {"item": dict(move), "sessions": sessions}


def get_trick_history(user_id, trick_id):
    conn = get_connection()
    trick = conn.execute(
        "SELECT * FROM tricks WHERE id = ? AND deleted_at IS NULL AND user_id = ?",
        (trick_id, user_id),
    ).fetchone()
    if not trick:
        conn.close()
        return None
    sessions = rows_to_list(conn.execute(
        "SELECT s.id, s.date, s.title, s.duration_mins, s.rating, s.reps "
        "FROM sessions s JOIN session_tricks st ON st.session_id = s.id "
        "WHERE st.trick_id = ? AND s.deleted_at IS NULL AND s.user_id = ? "
        "ORDER BY s.date DESC, s.id DESC",
        (trick_id, user_id),
    ).fetchall())
    conn.close()
    return {"item": dict(trick), "sessions": sessions}


# ---- EXPORT ----

def export_all(user_id):
    """This user's full snapshot suitable for JSON serialisation. Includes
    soft-deleted rows so users have a complete backup."""
    conn = get_connection()
    payload = {
        "schema_version": 2,
        "exported_at": date.today().isoformat(),
        "sessions":  rows_to_list(conn.execute(
            "SELECT * FROM sessions WHERE user_id = ?", (user_id,)).fetchall()),
        "moves":     rows_to_list(conn.execute(
            "SELECT * FROM moves WHERE user_id = ?", (user_id,)).fetchall()),
        "tricks":    rows_to_list(conn.execute(
            "SELECT * FROM tricks WHERE user_id = ?", (user_id,)).fetchall()),
        "session_moves":  rows_to_list(conn.execute(
            "SELECT sm.* FROM session_moves sm JOIN sessions s ON s.id = sm.session_id "
            "WHERE s.user_id = ?", (user_id,)).fetchall()),
        "session_tricks": rows_to_list(conn.execute(
            "SELECT st.* FROM session_tricks st JOIN sessions s ON s.id = st.session_id "
            "WHERE s.user_id = ?", (user_id,)).fetchall()),
        "settings":  rows_to_list(conn.execute(
            "SELECT key, value FROM settings WHERE user_id = ?", (user_id,)).fetchall()),
    }
    conn.close()
    return payload


# ---- DASHBOARD ----

def get_dashboard_data(user_id):
    conn = get_connection()

    settings = {r["key"]: r["value"] for r in conn.execute(
        "SELECT key, value FROM settings WHERE user_id = ?", (user_id,)
    ).fetchall()}
    try:
        brush_up_days = int(settings.get("brush_up_days", 14))
        if brush_up_days < 1:
            brush_up_days = 14
    except (TypeError, ValueError):
        brush_up_days = 14
    cutoff = (date.today() - timedelta(days=brush_up_days)).isoformat()

    total_sessions = conn.execute(
        "SELECT COUNT(*) as c FROM sessions WHERE deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["c"]
    total_mins = conn.execute(
        "SELECT COALESCE(SUM(duration_mins),0) as s FROM sessions WHERE deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["s"]
    total_moves = conn.execute(
        "SELECT COUNT(*) as c FROM moves WHERE deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["c"]
    total_tricks = conn.execute(
        "SELECT COUNT(*) as c FROM tricks WHERE deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["c"]
    perf_moves = conn.execute(
        "SELECT COUNT(*) as c FROM moves WHERE level='performance' AND deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["c"]
    perf_tricks = conn.execute(
        "SELECT COUNT(*) as c FROM tricks WHERE status='performance' AND deleted_at IS NULL AND user_id = ?",
        (user_id,),
    ).fetchone()["c"]

    last_session = conn.execute(
        "SELECT date FROM sessions WHERE deleted_at IS NULL AND user_id = ? ORDER BY date DESC, id DESC LIMIT 1",
        (user_id,),
    ).fetchone()

    recent_sessions = rows_to_list(
        conn.execute(
            "SELECT * FROM sessions WHERE deleted_at IS NULL AND user_id = ? ORDER BY date DESC, id DESC LIMIT 3",
            (user_id,),
        ).fetchall()
    )

    needs_brushup = rows_to_list(
        conn.execute(
            "SELECT * FROM tricks WHERE deleted_at IS NULL AND user_id = ? AND (last_practiced IS NULL OR last_practiced <= ?) "
            "ORDER BY last_practiced ASC NULLS FIRST LIMIT 5",
            (user_id, cutoff),
        ).fetchall()
    )

    # Oldest practice first so the most overdue trick sits at the top of the
    # scrollable Tricks in Progress card.
    tricks_in_progress = rows_to_list(
        conn.execute(
            "SELECT * FROM tricks WHERE deleted_at IS NULL AND user_id = ? AND status IN ('learning','drilling') "
            "AND (dashboard_include IS NULL OR dashboard_include = 1) "
            "ORDER BY last_practiced ASC NULLS FIRST, updated_at DESC LIMIT 50",
            (user_id,),
        ).fetchall()
    )

    moves_needing_work = rows_to_list(
        conn.execute(
            "SELECT * FROM moves WHERE deleted_at IS NULL AND user_id = ? AND level IN ('beginner','developing') "
            "AND (dashboard_include IS NULL OR dashboard_include = 1) "
            "ORDER BY last_practiced ASC NULLS FIRST, updated_at DESC LIMIT 50",
            (user_id,),
        ).fetchall()
    )

    # 14-day chart: session counts, minutes, and distinct tricks/moves practiced per day.
    today = date.today()
    start = (today - timedelta(days=13)).isoformat()
    agg = {
        r["date"]: {"count": r["c"], "minutes": r["m"] or 0}
        for r in conn.execute(
            "SELECT date, COUNT(*) AS c, COALESCE(SUM(duration_mins), 0) AS m "
            "FROM sessions WHERE date >= ? AND deleted_at IS NULL AND user_id = ? GROUP BY date",
            (start, user_id),
        ).fetchall()
    }
    tricks_agg = {
        r["date"]: r["tc"]
        for r in conn.execute(
            "SELECT s.date, COUNT(DISTINCT st.trick_id) AS tc "
            "FROM sessions s JOIN session_tricks st ON st.session_id = s.id "
            "WHERE s.date >= ? AND s.deleted_at IS NULL AND s.user_id = ? GROUP BY s.date",
            (start, user_id),
        ).fetchall()
    }
    moves_agg = {
        r["date"]: r["mc"]
        for r in conn.execute(
            "SELECT s.date, COUNT(DISTINCT sm.move_id) AS mc "
            "FROM sessions s JOIN session_moves sm ON sm.session_id = s.id "
            "WHERE s.date >= ? AND s.deleted_at IS NULL AND s.user_id = ? GROUP BY s.date",
            (start, user_id),
        ).fetchall()
    }
    thirty_days = []
    for i in range(13, -1, -1):
        d = (today - timedelta(days=i)).isoformat()
        e = agg.get(d, {"count": 0, "minutes": 0})
        thirty_days.append({
            "date": d,
            "count": e["count"],
            "minutes": e["minutes"],
            "tricks": tricks_agg.get(d, 0),
            "moves": moves_agg.get(d, 0),
        })

    conn.close()

    avg_mins = round(total_mins / total_sessions) if total_sessions else 0

    return {
        "total_sessions": total_sessions,
        "total_hours": round(total_mins / 60, 1),
        "total_moves": total_moves,
        "total_tricks": total_tricks,
        "perf_moves": perf_moves,
        "perf_tricks": perf_tricks,
        "avg_mins": avg_mins,
        "last_session_date": last_session["date"] if last_session else None,
        "recent_sessions": recent_sessions,
        "needs_brushup": needs_brushup,
        "tricks_in_progress": tricks_in_progress,
        "moves_needing_work": moves_needing_work,
        "thirty_days": thirty_days,
        "brush_up_days": brush_up_days,
    }
