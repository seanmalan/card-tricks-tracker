"""Manage user accounts for the card tracker.

Run inside the container:
    docker compose exec card-tricks python3 manage_users.py list
    docker compose exec card-tricks python3 manage_users.py create dad
    docker compose exec card-tricks python3 manage_users.py passwd dad

Or from the repo on the host with DATA_DIR pointing at the data folder.

The FIRST account created in a database claims all pre-existing rows, so
create the owner's account before anyone else's.
"""
import getpass
import sys

from database import change_password, create_user, get_user_by_username, init_db


def _read_password():
    pw = getpass.getpass("Password (min 6 chars): ")
    if len(pw) < 6:
        sys.exit("Password must be at least 6 characters.")
    if getpass.getpass("Confirm password: ") != pw:
        sys.exit("Passwords do not match.")
    return pw


def main():
    init_db()
    args = sys.argv[1:]
    if not args or args[0] not in ("create", "passwd", "list"):
        print(__doc__)
        sys.exit(1)
    cmd = args[0]

    if cmd == "list":
        import database
        conn = database.get_connection()
        rows = conn.execute("SELECT id, username, created_at FROM users ORDER BY id").fetchall()
        conn.close()
        if not rows:
            print("No accounts yet. The first account created claims all existing data.")
        for r in rows:
            print(f"  {r['id']:>3}  {r['username']}  (created {r['created_at']})")
        return

    if len(args) < 2:
        sys.exit(f"Usage: manage_users.py {cmd} <username>")
    username = args[1]

    if cmd == "create":
        if get_user_by_username(username):
            sys.exit(f"User '{username}' already exists.")
        pw = args[2] if len(args) > 2 else _read_password()
        if len(pw) < 6:
            sys.exit("Password must be at least 6 characters.")
        uid = create_user(username, pw)
        if uid is None:
            sys.exit("Username is taken.")
        print(f"Created account '{username}' (id {uid}).")
        return

    if cmd == "passwd":
        user = get_user_by_username(username)
        if not user:
            sys.exit(f"No user named '{username}'.")
        new = args[2] if len(args) > 2 else _read_password()
        current = getpass.getpass(f"Current password for {username}: ")
        if not change_password(user["id"], current, new):
            sys.exit("Current password is wrong — password not changed.")
        print(f"Password updated for '{username}'.")
        return


if __name__ == "__main__":
    main()
