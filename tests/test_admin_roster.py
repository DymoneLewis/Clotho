from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Dict

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def roster_client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    from backend.config import settings
    from backend.database import db
    from backend.main import app

    old_data_dir = settings.data_dir
    old_db_path = settings.db_path
    old_db_obj_path = db.db_path

    settings.data_dir = tmp_path
    settings.db_path = tmp_path / "clotho.db"
    db.db_path = settings.db_path
    db._initialized_paths.clear()
    db.init_db()

    with TestClient(app) as client:
        yield client

    settings.data_dir = old_data_dir
    settings.db_path = old_db_path
    db.db_path = old_db_obj_path
    db._initialized_paths.clear()


def _login_owner(client: TestClient) -> Dict[str, str]:
    r = client.post("/api/auth/login", json={"username": "owner", "password": os.getenv("APP_PASSWORD", "tempo1234")})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _register_user(client: TestClient, username: str) -> Dict[str, str]:
    r = client.post("/api/auth/register", json={"username": username, "password": "userpass123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_non_admin_cannot_see_scheduler_jobs_or_manage_admins(roster_client: TestClient):
    member_h = _register_user(roster_client, "plain_member")

    # Non-admin blocked from /api/scheduler/jobs and /api/auth/admins
    assert roster_client.get("/api/scheduler/jobs", headers=member_h).status_code == 403
    assert roster_client.get("/api/auth/admins", headers=member_h).status_code == 403
    assert roster_client.put("/api/auth/admins", headers=member_h, json={"usernames": ["plain_member"]}).status_code == 403

    # Non-admin gets empty scheduler_jobs list in /api/settings
    s_r = roster_client.get("/api/settings", headers=member_h)
    assert s_r.status_code == 200
    assert s_r.json()["scheduler_jobs"] == []


def test_admin_can_grant_and_revoke_admin_roster_dynamically(roster_client: TestClient):
    owner_h = _login_owner(roster_client)
    alice_h = _register_user(roster_client, "alice_ops")
    bob_h = _register_user(roster_client, "bob_member")

    # Owner gets all registered users in roster dropdown data
    get_r = roster_client.get("/api/auth/admins", headers=owner_h)
    assert get_r.status_code == 200, get_r.text
    usernames = [u["username"] for u in get_r.json()["users"]]
    assert "owner" in usernames
    assert "alice_ops" in usernames
    assert "bob_member" in usernames

    # Owner grants admin to alice_ops (even if owner omitted, owner stays protected!)
    put_r = roster_client.put("/api/auth/admins", headers=owner_h, json={"usernames": ["alice_ops"]})
    assert put_r.status_code == 200, put_r.text
    admins = set(put_r.json()["admins"])
    assert "owner" in admins
    assert "alice_ops" in admins
    assert "bob_member" not in admins

    # alice_ops is now admin -> /api/auth/me reflects is_admin=True & can access /api/scheduler/jobs
    me_alice = roster_client.get("/api/auth/me", headers=alice_h)
    assert me_alice.status_code == 200
    assert me_alice.json()["profile"]["is_admin"] is True
    assert roster_client.get("/api/scheduler/jobs", headers=alice_h).status_code == 200

    # bob_member still blocked
    assert roster_client.get("/api/scheduler/jobs", headers=bob_h).status_code == 403

    # Owner revokes alice_ops -> immediately loses admin rights
    revoke_r = roster_client.put("/api/auth/admins", headers=owner_h, json={"usernames": ["owner"]})
    assert revoke_r.status_code == 200
    assert "alice_ops" not in revoke_r.json()["admins"]
    me_alice2 = roster_client.get("/api/auth/me", headers=alice_h)
    assert me_alice2.json()["profile"]["is_admin"] is False
    assert roster_client.get("/api/scheduler/jobs", headers=alice_h).status_code == 403
