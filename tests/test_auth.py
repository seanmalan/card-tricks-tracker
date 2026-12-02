"""Auth and multi-user isolation tests."""
import importlib


def _make_client(db):
    import app as app_module
    importlib.reload(app_module)
    flask_app = app_module.create_app()
    flask_app.config["TESTING"] = True
    return flask_app


def test_unauthenticated_api_returns_401(db):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    for path in ("/api/dashboard", "/api/sessions", "/api/moves", "/api/tricks",
                 "/api/trash", "/api/settings", "/api/export"):
        r = c.get(path)
        assert r.status_code == 401, f"{path} should require login"
    # The frontend shell itself is served without login.
    assert c.get("/").status_code == 200


def test_unauthenticated_writes_return_401(db):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    r = c.post("/api/sessions", json={"date": "2026-04-01"})
    assert r.status_code == 401


def test_login_wrong_password(db, uid):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    r = c.post("/api/auth/login", json={"username": "test", "password": "nope"})
    assert r.status_code == 401
    assert c.get("/api/dashboard").status_code == 401


def test_login_locks_out_after_five_failures(db, uid):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    for _ in range(5):
        r = c.post("/api/auth/login", json={"username": "test", "password": "nope"})
        assert r.status_code == 401
    # Even the CORRECT password is now refused while locked out.
    r = c.post("/api/auth/login", json={"username": "test", "password": "testpass123"})
    assert r.status_code == 429


def test_login_then_me_and_logout(db, uid):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    r = c.post("/api/auth/login", json={"username": "test", "password": "testpass123"})
    assert r.status_code == 200
    assert c.get("/api/auth/me").get_json()["username"] == "test"
    c.post("/api/auth/logout")
    assert c.get("/api/dashboard").status_code == 401


def test_change_password(db, uid):
    flask_app = _make_client(db)
    c = flask_app.test_client()
    c.post("/api/auth/login", json={"username": "test", "password": "testpass123"})
    r = c.post("/api/auth/password", json={"current": "WRONG", "new": "newpass456"})
    assert r.status_code == 403
    r = c.post("/api/auth/password", json={"current": "testpass123", "new": "newpass456"})
    assert r.status_code == 200
    c.post("/api/auth/logout")
    assert c.post("/api/auth/login", json={"username": "test", "password": "testpass123"}).status_code == 401
    assert c.post("/api/auth/login", json={"username": "test", "password": "newpass456"}).status_code == 200


def test_users_are_isolated(db, uid):
    """User 2 can't see, edit, or delete user 1's data."""
    flask_app = _make_client(db)
    dad_id = db.create_user("dad", "dadpass123")
    assert dad_id is not None

    sean = flask_app.test_client()
    sean.post("/api/auth/login", json={"username": "test", "password": "testpass123"})
    dad = flask_app.test_client()
    dad.post("/api/auth/login", json={"username": "dad", "password": "dadpass123"})

    tid = sean.post("/api/tricks", json={"name": "Triumph"}).get_json()["id"]
    mid = sean.post("/api/moves", json={"name": "Classic Pass"}).get_json()["id"]

    # Dad sees nothing of Sean's library.
    assert dad.get("/api/tricks").get_json() == []
    assert dad.get("/api/moves").get_json() == []
    assert dad.get("/api/dashboard").get_json()["total_tricks"] == 0

    # Dad can't read, edit, or delete Sean's items by id.
    assert dad.get(f"/api/tricks/{tid}/history").status_code == 404
    assert dad.post("/api/tricks", json={"id": tid, "name": "Hacked"}).status_code == 404
    assert dad.delete(f"/api/tricks/{tid}").status_code == 200  # no-op, not an error
    assert dad.post(f"/api/tricks/{tid}/practiced").get_json()["session_id"] is None
    assert sean.get("/api/tricks").get_json()[0]["name"] == "Triumph"  # untouched

    # Dad can't link Sean's items into his own session.
    sid = dad.post("/api/sessions", json={"date": "2026-04-01", "trick_ids": [tid], "move_ids": [mid]}).get_json()["id"]
    sess = dad.get(f"/api/sessions/{sid}").get_json()
    assert sess["linked_tricks"] == []
    assert sess["linked_moves"] == []

    # Each user's trash is their own.
    sean.delete(f"/api/moves/{mid}")
    assert dad.get("/api/trash").get_json()["moves"] == []
    assert any(m["id"] == mid for m in sean.get("/api/trash").get_json()["moves"])


def test_first_user_claims_legacy_data(db):
    """Rows from before accounts existed belong to the first user created."""
    import sqlite3
    # Insert a pre-account row directly (as an old app version would have).
    conn = sqlite3.connect(db.get_db_path())
    conn.execute(
        "INSERT INTO moves (name, category, level, created_at, updated_at) "
        "VALUES ('Legacy Double Lift', 'Control', 'beginner', '2026-01-01', '2026-01-01')"
    )
    conn.commit()
    conn.close()

    sean_id = db.create_user("sean", "seanpass123")
    dad_id = db.create_user("dad", "dadpass123")

    sean_moves = {m["name"] for m in db.get_moves(sean_id)}
    dad_moves = {m["name"] for m in db.get_moves(dad_id)}
    assert "Legacy Double Lift" in sean_moves
    assert "Legacy Double Lift" not in dad_moves


def test_settings_are_per_user(db, uid):
    dad_id = db.create_user("dad", "dadpass123")
    db.set_setting(uid, "brush_up_days", "7")
    db.set_setting(dad_id, "brush_up_days", "30")
    assert db.get_all_settings(uid)["brush_up_days"] == "7"
    assert db.get_all_settings(dad_id)["brush_up_days"] == "30"
    assert db.get_dashboard_data(uid)["brush_up_days"] == 7
    assert db.get_dashboard_data(dad_id)["brush_up_days"] == 30


def test_username_case_insensitive(db):
    uid = db.create_user("Sean", "seanpass123")
    assert uid is not None
    # Same name different case is the same user (can't be duplicated)…
    assert db.create_user("SEAN", "otherpass123") is None
    # …and login works regardless of case.
    assert db.verify_user("sean", "seanpass123")["id"] == uid
    assert db.verify_user("SEAN", "seanpass123")["id"] == uid
