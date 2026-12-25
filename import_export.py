"""Load a Card Shark JSON export (GET /api/export?format=json) into one account.

Used to move a person's data from one install to another, e.g. Dad's
standalone container onto the shared home server:

    docker compose exec card-tricks python3 manage_users.py create <username>
    docker cp export.json card-tricks-tracker:/tmp/export.json
    docker compose exec card-tricks python3 import_export.py /tmp/export.json <username>

Rows get new ids; session links are remapped to them. Soft-deleted rows come
across still deleted, so the trash matches the source. The whole import is
one transaction: it either lands completely or not at all.

Refuses to touch an account that already has sessions, moves or tricks.
Pass --replace to delete that account's existing data first (take a
backup of data/tricks.db before doing that).
"""
import argparse
import json
import sys

from database import get_connection, get_user_by_username, init_db

DATA_TABLES = ("sessions", "moves", "tricks")


def _columns(c, table):
    return [r[1] for r in c.execute(f"PRAGMA table_info({table})").fetchall()]


def _owned_counts(c, user_id):
    return {
        t: c.execute(f"SELECT COUNT(*) FROM {t} WHERE user_id = ?", (user_id,)).fetchone()[0]
        for t in DATA_TABLES
    }


def _delete_user_data(c, user_id):
    # Link tables first: they hang off sessions, moves and tricks.
    c.execute(
        "DELETE FROM session_moves WHERE session_id IN (SELECT id FROM sessions WHERE user_id = ?) "
        "OR move_id IN (SELECT id FROM moves WHERE user_id = ?)",
        (user_id, user_id),
    )
    c.execute(
        "DELETE FROM session_tricks WHERE session_id IN (SELECT id FROM sessions WHERE user_id = ?) "
        "OR trick_id IN (SELECT id FROM tricks WHERE user_id = ?)",
        (user_id, user_id),
    )
    for t in DATA_TABLES:
        c.execute(f"DELETE FROM {t} WHERE user_id = ?", (user_id,))
    c.execute("DELETE FROM settings WHERE user_id = ?", (user_id,))


def _insert_rows(c, table, rows, user_id, skipped):
    """Insert export rows into `table` for `user_id`. Returns {old_id: new_id}.
    Export fields the table doesn't have are counted in `skipped`."""
    cols = set(_columns(c, table)) - {"id", "user_id"}
    id_map = {}
    for row in rows:
        fields = [k for k in row if k in cols]
        for k in row:
            if k not in cols and k not in ("id", "user_id"):
                skipped[f"{table}.{k}"] = skipped.get(f"{table}.{k}", 0) + 1
        names = ", ".join(fields + ["user_id"])
        marks = ", ".join("?" for _ in range(len(fields) + 1))
        c.execute(
            f"INSERT INTO {table} ({names}) VALUES ({marks})",
            [row[k] for k in fields] + [user_id],
        )
        id_map[row["id"]] = c.lastrowid
    return id_map


def import_export(payload, username, replace=False):
    """Import `payload` (a parsed export) into `username`'s account.
    Returns a summary dict. Raises ValueError on anything that should stop it."""
    if not isinstance(payload, dict) or not all(
        isinstance(payload.get(t), list) for t in DATA_TABLES
    ):
        raise ValueError("Not a Card Shark export: sessions, moves and tricks lists are missing")

    user = get_user_by_username(username)
    if not user:
        raise ValueError(f"No user named '{username}'. Create it first with manage_users.py create.")
    user_id = user["id"]

    conn = get_connection()
    c = conn.cursor()
    try:
        c.execute("BEGIN")
        existing = _owned_counts(c, user_id)
        if any(existing.values()):
            if not replace:
                raise ValueError(
                    f"'{username}' already has data {existing}. "
                    "Re-run with --replace to delete it and import over the top."
                )
            _delete_user_data(c, user_id)

        skipped = {}
        session_ids = _insert_rows(c, "sessions", payload["sessions"], user_id, skipped)
        move_ids = _insert_rows(c, "moves", payload["moves"], user_id, skipped)
        trick_ids = _insert_rows(c, "tricks", payload["tricks"], user_id, skipped)

        links = {"session_moves": 0, "session_tricks": 0, "dropped": 0}
        for table, other_key, other_ids in (
            ("session_moves", "move_id", move_ids),
            ("session_tricks", "trick_id", trick_ids),
        ):
            for link in payload.get(table) or []:
                s = session_ids.get(link.get("session_id"))
                o = other_ids.get(link.get(other_key))
                if s is None or o is None:
                    links["dropped"] += 1
                    continue
                c.execute(
                    f"INSERT OR IGNORE INTO {table} (session_id, {other_key}) VALUES (?, ?)", (s, o)
                )
                links[table] += c.rowcount

        for s in payload.get("settings") or []:
            c.execute(
                "INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, ?, ?)",
                (user_id, s["key"], str(s["value"])),
            )
        c.execute(
            "INSERT OR IGNORE INTO settings (user_id, key, value) VALUES (?, 'brush_up_days', '14')",
            (user_id,),
        )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return {
        "user_id": user_id,
        "replaced": existing if any(existing.values()) else None,
        "sessions": len(session_ids),
        "moves": len(move_ids),
        "tricks": len(trick_ids),
        "links": links,
        "settings": len(payload.get("settings") or []),
        "skipped_fields": skipped,
    }


def main():
    parser = argparse.ArgumentParser(description="Import a Card Shark JSON export into one account.")
    parser.add_argument("export_file", help="JSON file from /api/export?format=json")
    parser.add_argument("username", help="account that will own the imported data")
    parser.add_argument("--replace", action="store_true",
                        help="delete the account's existing data before importing")
    args = parser.parse_args()

    init_db()
    with open(args.export_file, encoding="utf-8") as f:
        payload = json.load(f)
    try:
        summary = import_export(payload, args.username, replace=args.replace)
    except ValueError as err:
        sys.exit(f"Import refused: {err}")

    if summary["replaced"]:
        print(f"Deleted existing data first: {summary['replaced']}")
    print(
        f"Imported into '{args.username}' (id {summary['user_id']}): "
        f"{summary['sessions']} sessions, {summary['moves']} moves, {summary['tricks']} tricks, "
        f"{summary['links']['session_moves']} session-move and "
        f"{summary['links']['session_tricks']} session-trick links, "
        f"{summary['settings']} settings."
    )
    if summary["links"]["dropped"]:
        print(f"Warning: {summary['links']['dropped']} links pointed at rows missing from the export.")
    if summary["skipped_fields"]:
        print(f"Fields this install doesn't have (not imported): {summary['skipped_fields']}")


if __name__ == "__main__":
    main()
