"""Direct-API tests for database.py — covers the bug fixes plus the new
soft-delete / synthetic-session behaviour."""


def _add_move(db, uid, name="Classic Pass"):
    return db.upsert_move(uid, {"name": name})


def _add_trick(db, uid, name="Ambitious Card"):
    return db.upsert_trick(uid, {"name": name})


def test_init_creates_tables_and_default_settings(db, uid):
    settings = db.get_all_settings(uid)
    assert settings.get("brush_up_days") == "14"


def test_upsert_returns_new_id(db, uid):
    mid = _add_move(db, uid, "Riffle Pass")
    assert isinstance(mid, int) and mid > 0


def test_create_session_uses_session_date_for_last_practiced(db, uid):
    mid = _add_move(db, uid)
    db.create_session(uid, {"date": "2025-01-15", "duration": 30, "move_ids": [mid]})
    moves = db.get_moves(uid)
    m = next(x for x in moves if x["id"] == mid)
    assert m["last_practiced"] == "2025-01-15"
    assert m["practice_count"] == 1


def test_backfill_session_does_not_overwrite_more_recent_last_practiced(db, uid):
    mid = _add_move(db, uid)
    db.create_session(uid, {"date": "2026-04-01", "move_ids": [mid]})
    db.create_session(uid, {"date": "2025-01-15", "move_ids": [mid]})  # backfilled
    m = next(x for x in db.get_moves(uid) if x["id"] == mid)
    assert m["last_practiced"] == "2026-04-01"
    assert m["practice_count"] == 2


def test_delete_session_recomputes_last_practiced(db, uid):
    mid = _add_move(db, uid)
    sid_old = db.create_session(uid, {"date": "2025-01-15", "move_ids": [mid]})
    sid_new = db.create_session(uid, {"date": "2026-04-01", "move_ids": [mid]})
    db.delete_session(uid, sid_new)
    m = next(x for x in db.get_moves(uid) if x["id"] == mid)
    assert m["last_practiced"] == "2025-01-15"
    assert m["practice_count"] == 1


def test_soft_delete_session_keeps_row(db, uid):
    mid = _add_move(db, uid)
    sid = db.create_session(uid, {"date": "2026-01-01", "move_ids": [mid]})
    db.delete_session(uid, sid)
    assert db.get_sessions(uid) == []
    trash = db.get_deleted_items(uid)
    assert any(s["id"] == sid for s in trash["sessions"])


def test_restore_session_brings_back_practice_count(db, uid):
    mid = _add_move(db, uid)
    sid = db.create_session(uid, {"date": "2026-01-01", "move_ids": [mid]})
    db.delete_session(uid, sid)
    assert db.restore_session(uid, sid) is True
    assert any(s["id"] == sid for s in db.get_sessions(uid))
    m = next(x for x in db.get_moves(uid) if x["id"] == mid)
    assert m["practice_count"] == 1
    assert m["last_practiced"] == "2026-01-01"


def test_soft_delete_move_then_restore(db, uid):
    mid = _add_move(db, uid, "Hindu Pass")
    db.delete_move(uid, mid)
    assert all(m["id"] != mid for m in db.get_moves(uid))
    assert mid in [m["id"] for m in db.get_deleted_items(uid)["moves"]]
    assert db.restore_move(uid, mid) is True
    assert any(m["id"] == mid for m in db.get_moves(uid))


def test_purge_move_only_works_on_trashed(db, uid):
    mid = _add_move(db, uid)
    assert db.purge_move(uid, mid) is False  # active, not in trash
    db.delete_move(uid, mid)
    assert db.purge_move(uid, mid) is True


def test_mark_trick_practiced_creates_synthetic_session_idempotently(db, uid):
    tid = _add_trick(db, uid)
    sid1 = db.mark_trick_practiced(uid, tid)
    sid2 = db.mark_trick_practiced(uid, tid)  # same day → no new session
    assert isinstance(sid1, int)
    assert sid2 is None
    sessions = db.get_sessions(uid)
    quick = [s for s in sessions if s["title"] == "Quick practice"]
    assert len(quick) == 1
    t = next(x for x in db.get_tricks(uid) if x["id"] == tid)
    assert t["practice_count"] == 1
    assert t["last_practiced"] is not None


def test_brush_up_days_falls_back_on_bad_value(db, uid):
    db.set_setting(uid, "brush_up_days", "not-a-number")
    data = db.get_dashboard_data(uid)
    assert data["brush_up_days"] == 14


def test_dashboard_excludes_deleted(db, uid):
    mid = _add_move(db, uid, "Will Be Deleted")
    db.delete_move(uid, mid)
    data = db.get_dashboard_data(uid)
    assert data["total_moves"] == 0


def test_history_returns_sessions(db, uid):
    tid = _add_trick(db, uid)
    db.create_session(uid, {"date": "2026-04-01", "trick_ids": [tid], "duration": 20})
    db.create_session(uid, {"date": "2026-04-02", "trick_ids": [tid], "duration": 15})
    h = db.get_trick_history(uid, tid)
    assert len(h["sessions"]) == 2
    assert h["sessions"][0]["date"] == "2026-04-02"  # most recent first


def test_export_includes_all_tables(db, uid):
    _add_move(db, uid)
    _add_trick(db, uid)
    payload = db.export_all(uid)
    for k in ("sessions", "moves", "tricks", "session_moves", "session_tricks", "settings"):
        assert k in payload


def test_update_session_changes_date_and_refreshes_last_practiced(db, uid):
    mid = _add_move(db, uid)
    sid = db.create_session(uid, {"date": "2026-04-01", "move_ids": [mid]})
    assert db.update_session(uid, sid, {"date": "2026-04-10"}) is True
    m = next(x for x in db.get_moves(uid) if x["id"] == mid)
    assert m["last_practiced"] == "2026-04-10"
