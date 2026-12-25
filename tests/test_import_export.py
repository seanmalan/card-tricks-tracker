"""Tests for import_export.py: moving an export into an account."""
import importlib

import pytest


@pytest.fixture
def importer(db):
    import import_export
    importlib.reload(import_export)  # bind to the freshly reloaded database module
    return import_export


def _populate(db, uid):
    move = db.upsert_move(uid, {"name": "Double Lift", "category": "Lifts", "notes": "keep it soft"})
    gone = db.upsert_move(uid, {"name": "Old Pass"})
    trick = db.upsert_trick(uid, {"name": "Ambitious Card", "method": "DL to top"})
    sid = db.create_session(uid, {"date": "2026-04-03", "duration": 20, "notes": "good",
                                  "move_ids": [move, gone], "trick_ids": [trick]})
    db.delete_move(uid, gone)
    db.set_setting(uid, "brush_up_days", "21")
    return sid


def _snapshot(db, uid):
    """The export minus ids, so two accounts can be compared."""
    data = db.export_all(uid)
    names = {
        "moves": {m["id"]: m["name"] for m in data["moves"]},
        "tricks": {t["id"]: t["name"] for t in data["tricks"]},
        "sessions": {s["id"]: s["date"] for s in data["sessions"]},
    }
    strip = lambda rows: sorted(
        (tuple(sorted((k, v) for k, v in r.items() if k not in ("id", "user_id"))) for r in rows)
    )
    return {
        "sessions": strip(data["sessions"]),
        "moves": strip(data["moves"]),
        "tricks": strip(data["tricks"]),
        "session_moves": sorted((names["sessions"][l["session_id"]], names["moves"][l["move_id"]])
                                for l in data["session_moves"]),
        "session_tricks": sorted((names["sessions"][l["session_id"]], names["tricks"][l["trick_id"]])
                                 for l in data["session_tricks"]),
        "settings": sorted((s["key"], s["value"]) for s in data["settings"]),
    }


def test_round_trip_into_new_account(db, uid, importer):
    _populate(db, uid)
    db.create_user("alice", "alicepass123")
    summary = importer.import_export(db.export_all(uid), "alice")
    alice = db.get_user_by_username("alice")["id"]

    assert summary["sessions"] == 1 and summary["moves"] == 2 and summary["tricks"] == 1
    assert summary["links"] == {"session_moves": 2, "session_tricks": 1, "dropped": 0}
    assert _snapshot(db, alice) == _snapshot(db, uid)
    # The soft-deleted move came across still deleted.
    assert [m["name"] for m in db.get_moves(alice)] == ["Double Lift"]


def test_source_account_is_untouched(db, uid, importer):
    _populate(db, uid)
    before = _snapshot(db, uid)
    db.create_user("alice", "alicepass123")
    importer.import_export(db.export_all(uid), "alice")
    assert _snapshot(db, uid) == before


def test_refuses_account_with_data_unless_replace(db, uid, importer):
    _populate(db, uid)
    payload = db.export_all(uid)
    db.create_user("alice", "alicepass123")
    alice = db.get_user_by_username("alice")["id"]
    db.upsert_move(alice, {"name": "Stale Move"})

    with pytest.raises(ValueError, match="already has data"):
        importer.import_export(payload, "alice")
    assert [m["name"] for m in db.get_moves(alice)] == ["Stale Move"]

    summary = importer.import_export(payload, "alice", replace=True)
    assert summary["replaced"]["moves"] == 1
    assert _snapshot(db, alice) == _snapshot(db, uid)


def test_unknown_user_and_bad_payload_are_refused(db, uid, importer):
    with pytest.raises(ValueError, match="No user named"):
        importer.import_export(db.export_all(uid), "nobody")
    with pytest.raises(ValueError, match="Not a Card Shark export"):
        importer.import_export({"moves": []}, "test")


def test_failed_import_leaves_nothing_behind(db, uid, importer):
    db.create_user("alice", "alicepass123")
    alice = db.get_user_by_username("alice")["id"]
    payload = {"sessions": [{"id": 1, "date": "2026-04-03", "created_at": "2026-04-03"}],
               "moves": [{"id": 1, "name": None, "created_at": "x", "updated_at": "x"}],  # NOT NULL
               "tricks": []}
    with pytest.raises(Exception):
        importer.import_export(payload, "alice")
    assert db.get_sessions(alice) == [] and db.get_moves(alice) == []
