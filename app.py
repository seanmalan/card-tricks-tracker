import csv
import io
import json
import logging
import os
import sys
import threading
import time
from datetime import timedelta
from flask import Flask, Response, g, jsonify, request, send_from_directory, session

import database as db


log = logging.getLogger(__name__)

# Desktop mode (main.py) sets this so the local single-user app keeps working
# without a login screen. Never set it on a deployed server.
AUTO_LOGIN_USER = os.environ.get("CARD_TRACKER_AUTO_LOGIN", "").strip() or None

# ---- LOGIN THROTTLE ----
# In-memory per-username failure tracking: 5 bad passwords lock the username
# out for 15 minutes. Resets on a successful login. Per-process (a container
# restart clears it), which is fine for a family app.
_MAX_FAILURES = 5
_LOCKOUT_SECONDS = 15 * 60
_login_state = {}  # username(lower) -> {"failures": int, "locked_until": epoch}
_login_lock = threading.Lock()


def _json_body():
    """Return parsed JSON body or raise a 400-friendly ValueError."""
    data = request.get_json(silent=True)
    if data is None:
        raise ValueError("Request body must be valid JSON with Content-Type: application/json")
    return data


def create_app():
    # Handle PyInstaller bundled path for static files
    if getattr(sys, "frozen", False):
        base_dir = sys._MEIPASS
    else:
        base_dir = os.path.dirname(os.path.abspath(__file__))

    static_dir = os.path.join(base_dir, "static")
    app = Flask(__name__, static_folder=static_dir)

    db.init_db()
    app.secret_key = db.get_or_create_secret_key()
    app.config.update(
        SESSION_COOKIE_NAME="cardtracker_session",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
    )

    # Desktop mode: make sure the auto-login user exists (it claims any
    # pre-account data when it's the first user).
    if AUTO_LOGIN_USER:
        db.ensure_user(AUTO_LOGIN_USER)

    @app.errorhandler(Exception)
    def handle_unexpected(err):
        # ValueError → 400 (bad input). Everything else → 500 with logged trace.
        if isinstance(err, ValueError):
            return jsonify({"ok": False, "error": str(err)}), 400
        log.exception("Unhandled error in request")
        return jsonify({"ok": False, "error": "Internal server error"}), 500

    @app.before_request
    def auth_guard():
        # The frontend shell and static assets are served without login;
        # only the data API is protected.
        if not request.path.startswith("/api/"):
            return None
        if request.path == "/api/auth/login":
            return None

        if AUTO_LOGIN_USER:
            # Desktop mode: ensure_user at startup guarantees this exists.
            auto_user = db.get_user_by_username(AUTO_LOGIN_USER)
            if auto_user:
                session["uid"] = auto_user["id"]
                session.permanent = True

        uid = session.get("uid")
        user = db.get_user(uid) if uid else None
        if not user:
            session.clear()
            return jsonify({"ok": False, "error": "Not logged in"}), 401
        g.user = user
        return None

    # ---- AUTH ----

    @app.route("/api/auth/login", methods=["POST"])
    def login():
        data = _json_body()
        username = (data.get("username") or "").strip()
        password = data.get("password") or ""
        if not username or not password:
            raise ValueError("Username and password are required")

        key = username.lower()
        with _login_lock:
            state = _login_state.get(key)
            if state and state.get("locked_until", 0) > time.time():
                wait = int(state["locked_until"] - time.time())
                return jsonify({"ok": False, "error": f"Too many failed attempts. Try again in ~{max(wait // 60, 1)} minute(s)."}), 429

        user = db.verify_user(username, password)
        if not user:
            with _login_lock:
                state = _login_state.setdefault(key, {"failures": 0})
                state["failures"] += 1
                if state["failures"] >= _MAX_FAILURES:
                    state["locked_until"] = time.time() + _LOCKOUT_SECONDS
                    state["failures"] = 0
            time.sleep(0.3)  # slow down brute force
            return jsonify({"ok": False, "error": "Wrong username or password"}), 401

        with _login_lock:
            _login_state.pop(key, None)
        session.clear()
        session["uid"] = user["id"]
        session.permanent = True
        return jsonify({"ok": True, "username": user["username"]})

    @app.route("/api/auth/logout", methods=["POST"])
    def logout():
        session.clear()
        return jsonify({"ok": True})

    @app.route("/api/auth/me", methods=["GET"])
    def me():
        return jsonify({"username": g.user["username"]})

    @app.route("/api/auth/password", methods=["POST"])
    def change_password():
        data = _json_body()
        if not db.change_password(g.user["id"], data.get("current") or "", data.get("new") or ""):
            return jsonify({"ok": False, "error": "Current password is wrong"}), 403
        return jsonify({"ok": True})

    @app.after_request
    def mark_session_cookie_secure(response):
        # Behind the Cloudflare tunnel the browser sees HTTPS while the app
        # sees plain HTTP; cloudflared tells us the real scheme. Local desktop
        # use (no header, plain HTTP) keeps a non-Secure cookie so it works.
        proto = request.headers.get("X-Forwarded-Proto", "")
        if request.path.startswith("/api/") and (request.is_secure or proto == "https"):
            response.set_cookie(
                app.config["SESSION_COOKIE_NAME"],
                secure=True,
                httponly=True,
                samesite="Lax",
            )
        return response

    # ---- Serve frontend ----

    @app.route("/")
    def index():
        return send_from_directory(static_dir, "index.html")

    # ---- Dashboard ----

    @app.route("/api/dashboard")
    def dashboard():
        return jsonify(db.get_dashboard_data(g.user["id"]))

    # ---- Sessions ----

    @app.route("/api/sessions", methods=["GET"])
    def get_sessions():
        return jsonify(db.get_sessions(g.user["id"]))

    @app.route("/api/sessions/<int:session_id>", methods=["GET"])
    def get_session(session_id):
        sess = db.get_session(g.user["id"], session_id)
        if not sess:
            return jsonify({"ok": False, "error": "Session not found"}), 404
        return jsonify(sess)

    @app.route("/api/sessions", methods=["POST"])
    def create_session():
        data = _json_body()
        if not data.get("date"):
            raise ValueError("Session date is required")
        sid = db.create_session(g.user["id"], data)
        return jsonify({"ok": True, "id": sid})

    @app.route("/api/sessions/<int:session_id>", methods=["PUT"])
    def update_session(session_id):
        data = _json_body()
        if not data.get("date"):
            raise ValueError("Session date is required")
        if not db.update_session(g.user["id"], session_id, data):
            return jsonify({"ok": False, "error": "Session not found"}), 404
        return jsonify({"ok": True})

    @app.route("/api/sessions/<int:session_id>", methods=["DELETE"])
    def delete_session(session_id):
        db.delete_session(g.user["id"], session_id)
        return jsonify({"ok": True})

    @app.route("/api/sessions/<int:session_id>/restore", methods=["POST"])
    def restore_session(session_id):
        if not db.restore_session(g.user["id"], session_id):
            return jsonify({"ok": False, "error": "Session not in trash"}), 404
        return jsonify({"ok": True})

    # ---- Moves ----

    @app.route("/api/moves", methods=["GET"])
    def get_moves():
        return jsonify(db.get_moves(g.user["id"]))

    @app.route("/api/moves", methods=["POST"])
    def upsert_move():
        data = _json_body()
        if not (data.get("name") or "").strip():
            raise ValueError("Move name is required")
        mid = db.upsert_move(g.user["id"], data)
        if mid is None:
            return jsonify({"ok": False, "error": "Move not found"}), 404
        return jsonify({"ok": True, "id": mid})

    @app.route("/api/moves/<int:move_id>", methods=["DELETE"])
    def delete_move(move_id):
        db.delete_move(g.user["id"], move_id)
        return jsonify({"ok": True})

    @app.route("/api/moves/<int:move_id>/restore", methods=["POST"])
    def restore_move(move_id):
        if not db.restore_move(g.user["id"], move_id):
            return jsonify({"ok": False, "error": "Move not in trash"}), 404
        return jsonify({"ok": True})

    @app.route("/api/moves/<int:move_id>/purge", methods=["DELETE"])
    def purge_move(move_id):
        if not db.purge_move(g.user["id"], move_id):
            return jsonify({"ok": False, "error": "Move not in trash"}), 404
        return jsonify({"ok": True})

    @app.route("/api/moves/<int:move_id>/history", methods=["GET"])
    def move_history(move_id):
        h = db.get_move_history(g.user["id"], move_id)
        if not h:
            return jsonify({"ok": False, "error": "Move not found"}), 404
        return jsonify(h)

    @app.route("/api/moves/<int:move_id>/dashboard", methods=["PATCH"])
    def set_move_dashboard(move_id):
        data = _json_body()
        db.set_move_dashboard_include(g.user["id"], move_id, data.get("include", True))
        return jsonify({"ok": True})

    # ---- Tricks ----

    @app.route("/api/tricks", methods=["GET"])
    def get_tricks():
        return jsonify(db.get_tricks(g.user["id"]))

    @app.route("/api/tricks", methods=["POST"])
    def upsert_trick():
        data = _json_body()
        if not (data.get("name") or "").strip():
            raise ValueError("Trick name is required")
        tid = db.upsert_trick(g.user["id"], data)
        if tid is None:
            return jsonify({"ok": False, "error": "Trick not found"}), 404
        return jsonify({"ok": True, "id": tid})

    @app.route("/api/tricks/<int:trick_id>/practiced", methods=["POST"])
    def mark_practiced(trick_id):
        sid = db.mark_trick_practiced(g.user["id"], trick_id)
        return jsonify({"ok": True, "session_id": sid})

    @app.route("/api/tricks/<int:trick_id>", methods=["DELETE"])
    def delete_trick(trick_id):
        db.delete_trick(g.user["id"], trick_id)
        return jsonify({"ok": True})

    @app.route("/api/tricks/<int:trick_id>/restore", methods=["POST"])
    def restore_trick(trick_id):
        if not db.restore_trick(g.user["id"], trick_id):
            return jsonify({"ok": False, "error": "Trick not in trash"}), 404
        return jsonify({"ok": True})

    @app.route("/api/tricks/<int:trick_id>/purge", methods=["DELETE"])
    def purge_trick(trick_id):
        if not db.purge_trick(g.user["id"], trick_id):
            return jsonify({"ok": False, "error": "Trick not in trash"}), 404
        return jsonify({"ok": True})

    @app.route("/api/tricks/<int:trick_id>/history", methods=["GET"])
    def trick_history(trick_id):
        h = db.get_trick_history(g.user["id"], trick_id)
        if not h:
            return jsonify({"ok": False, "error": "Trick not found"}), 404
        return jsonify(h)

    @app.route("/api/tricks/<int:trick_id>/dashboard", methods=["PATCH"])
    def set_trick_dashboard(trick_id):
        data = _json_body()
        db.set_trick_dashboard_include(g.user["id"], trick_id, data.get("include", True))
        return jsonify({"ok": True})

    # ---- Trash / Restore ----

    @app.route("/api/trash", methods=["GET"])
    def list_trash():
        return jsonify(db.get_deleted_items(g.user["id"]))

    # ---- Export ----

    @app.route("/api/export", methods=["GET"])
    def export_data():
        fmt = (request.args.get("format") or "json").lower()
        payload = db.export_all(g.user["id"])
        stamp = payload["exported_at"]

        if fmt == "json":
            body = json.dumps(payload, indent=2)
            return Response(
                body,
                mimetype="application/json",
                headers={"Content-Disposition": f'attachment; filename="prestige-export-{stamp}.json"'},
            )

        if fmt == "csv":
            buf = io.StringIO()
            for table in ("sessions", "moves", "tricks", "session_moves", "session_tricks", "settings"):
                rows = payload[table]
                buf.write(f"# {table}\n")
                if rows:
                    fields = list(rows[0].keys())
                    w = csv.DictWriter(buf, fieldnames=fields)
                    w.writeheader()
                    for r in rows:
                        w.writerow(r)
                buf.write("\n")
            return Response(
                buf.getvalue(),
                mimetype="text/csv",
                headers={"Content-Disposition": f'attachment; filename="prestige-export-{stamp}.csv"'},
            )

        raise ValueError("format must be 'json' or 'csv'")

    # ---- Settings ----

    @app.route("/api/settings", methods=["GET"])
    def get_settings():
        return jsonify(db.get_all_settings(g.user["id"]))

    @app.route("/api/settings", methods=["POST"])
    def update_setting():
        data = _json_body()
        key = data.get("key")
        if not key:
            raise ValueError("Setting key is required")
        db.set_setting(g.user["id"], key, data.get("value", ""))
        return jsonify({"ok": True})

    return app
