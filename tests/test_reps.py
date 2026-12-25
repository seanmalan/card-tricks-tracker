"""Reps per session and the rep totals on moves and tricks."""
import sqlite3

import pytest


def _reps(db, uid):
    moves = {m["name"]: m["rep_count"] for m in db.get_moves(uid)}
    tricks = {t["name"]: t["rep_count"] for t in db.get_tricks(uid)}
    return moves, tricks


def test_session_reps_add_up_on_every_linked_item(db, uid):
    dl = db.upsert_move(uid, {"name": "Double Lift"})
    pass_ = db.upsert_move(uid, {"name": "Classic Pass"})
    ac = db.upsert_trick(uid, {"name": "Ambitious Card"})
    db.create_session(uid, {"date": "2026-12-01", "reps": 20, "move_ids": [dl, pass_], "trick_ids": [ac]})
    db.create_session(uid, {"date": "2026-12-02", "reps": 5, "move_ids": [dl]})

    moves, tricks = _reps(db, uid)
    assert moves == {"Double Lift": 25, "Classic Pass": 20}
    assert tricks == {"Ambitious Card": 20}


def test_reps_default_to_one_and_unpractised_items_show_zero(db, uid):
    dl = db.upsert_move(uid, {"name": "Double Lift"})
    db.upsert_move(uid, {"name": "Never Done"})
    db.create_session(uid, {"date": "2026-12-01", "move_ids": [dl]})
    moves, _ = _reps(db, uid)
    assert moves == {"Double Lift": 1, "Never Done": 0}


def test_deleted_sessions_drop_out_and_come_back_on_restore(db, uid):
    dl = db.upsert_move(uid, {"name": "Double Lift"})
    keep = db.create_session(uid, {"date": "2026-12-01", "reps": 3, "move_ids": [dl]})
    gone = db.create_session(uid, {"date": "2026-12-02", "reps": 10, "move_ids": [dl]})
    db.delete_session(uid, gone)
    assert _reps(db, uid)[0] == {"Double Lift": 3}
    db.restore_session(uid, gone)
    assert _reps(db, uid)[0] == {"Double Lift": 13}
    assert keep


def test_editing_a_session_changes_its_reps(db, uid):
    ac = db.upsert_trick(uid, {"name": "Ambitious Card"})
    sid = db.create_session(uid, {"date": "2026-12-01", "reps": 4, "trick_ids": [ac]})
    db.update_session(uid, sid, {"date": "2026-12-01", "reps": 12})
    assert _reps(db, uid)[1] == {"Ambitious Card": 12}
    # An edit that doesn't mention reps keeps the current count.
    db.update_session(uid, sid, {"date": "2026-12-01", "notes": "smoother"})
    assert _reps(db, uid)[1] == {"Ambitious Card": 12}


@pytest.mark.parametrize("bad", [0, -3, 10000, "lots", 2.5])
def test_invalid_reps_are_refused(db, uid, bad):
    with pytest.raises(ValueError):
        db.create_session(uid, {"date": "2026-12-01", "reps": bad})


def test_other_users_sessions_do_not_count(db, uid):
    dl = db.upsert_move(uid, {"name": "Double Lift"})
    db.create_session(uid, {"date": "2026-12-01", "reps": 7, "move_ids": [dl]})
    other = db.create_user("dad", "secret123")
    # Linking someone else's move is silently dropped, so it adds nothing.
    db.create_session(other, {"date": "2026-12-01", "reps": 50, "move_ids": [dl]})
    assert _reps(db, uid)[0] == {"Double Lift": 7}


def test_existing_sessions_count_as_one_rep_after_upgrade(data_dir):
    """A database from before reps existed: every old session becomes one rep."""
    import importlib
    import database
    importlib.reload(database)
    database.init_db()
    uid = database.create_user("dad", "secret123")
    dl = database.upsert_move(uid, {"name": "Double Lift"})
    for day in ("2026-11-01", "2026-11-02", "2026-11-03"):
        database.create_session(uid, {"date": day, "move_ids": [dl]})

    # Rebuild sessions without the reps column, as an older install had it.
    conn = sqlite3.connect(database.get_db_path())
    conn.executescript("""
        PRAGMA foreign_keys = OFF;
        CREATE TABLE sessions_old AS SELECT id, date, duration_mins, title, focus, moves_practiced,
            notes, rating, created_at, user_id, deleted_at FROM sessions;
        DROP TABLE sessions;
        ALTER TABLE sessions_old RENAME TO sessions;
    """)
    conn.close()
    assert "reps" not in [r[1] for r in sqlite3.connect(database.get_db_path()).execute("PRAGMA table_info(sessions)")]

    database.init_db()
    assert {m["name"]: m["rep_count"] for m in database.get_moves(uid)} == {"Double Lift": 3}


def test_api_logs_and_edits_reps(client):
    mid = client.post("/api/moves", json={"name": "Double Lift"}).get_json()["id"]
    sid = client.post("/api/sessions", json={"date": "2026-12-01", "reps": 15, "move_ids": [mid]}).get_json()["id"]
    assert client.get("/api/moves").get_json()[0]["rep_count"] == 15
    assert client.get(f"/api/sessions/{sid}").get_json()["reps"] == 15

    r = client.put(f"/api/sessions/{sid}", json={"date": "2026-12-01", "reps": 30})
    assert r.status_code == 200
    assert client.get("/api/moves").get_json()[0]["rep_count"] == 30

    assert client.post("/api/sessions", json={"date": "2026-12-01", "reps": 0}).status_code == 400
    history = client.get(f"/api/moves/{mid}/history").get_json()
    assert history["sessions"][0]["reps"] == 30
