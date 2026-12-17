from __future__ import annotations

import sys
from pathlib import Path
from typing import Dict

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def reset_client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    from backend.config import settings
    from backend.database import db
    from backend.main import app
    from backend.services.security import security_guard

    old_data_dir = settings.data_dir
    old_db_path = settings.db_path
    old_db_obj_path = db.db_path

    settings.data_dir = tmp_path
    settings.db_path = tmp_path / "clotho.db"
    db.db_path = settings.db_path
    db._initialized_paths.clear()
    db.init_db()
    security_guard._login_failures.clear()

    with TestClient(app) as client:
        yield client

    settings.data_dir = old_data_dir
    settings.db_path = old_db_path
    db.db_path = old_db_obj_path
    db._initialized_paths.clear()


def test_register_recovery_key_and_reset_flow(reset_client: TestClient):
    # Register new user -> receives one-time Recovery Key
    reg = reset_client.post(
        "/api/auth/register",
        json={"username": "reset_alice", "password": "oldpass123", "email": "alice@example.com"},
    )
    assert reg.status_code == 200, reg.text
    data = reg.json()
    rk = data["recovery_key"]
    assert rk.startswith("CLTH-")
    assert data["profile"]["has_recovery_key"] is True

    # Wrong recovery key rejected
    bad = reset_client.post(
        "/api/auth/password-reset/by-recovery-key",
        json={"username": "reset_alice", "recovery_key": "CLTH-XXXX-YYYY-ZZZZ", "new_password": "newpass999"},
    )
    assert bad.status_code == 400

    # Valid recovery key (lowercase, hyphens stripped) resets password and rotates key
    compact_rk = rk.replace("-", "").lower()
    ok = reset_client.post(
        "/api/auth/password-reset/by-recovery-key",
        json={"username": "reset_alice", "recovery_key": compact_rk, "new_password": "newpass999"},
    )
    assert ok.status_code == 200, ok.text
    new_rk = ok.json()["new_recovery_key"]
    assert new_rk.startswith("CLTH-") and new_rk != rk

    # Old password fails, new password succeeds
    login_old = reset_client.post("/api/auth/login", json={"username": "reset_alice", "password": "oldpass123"})
    assert login_old.status_code == 401
    login_new = reset_client.post("/api/auth/login", json={"username": "reset_alice", "password": "newpass999"})
    assert login_new.status_code == 200, login_new.text
    auth_headers = {"Authorization": f"Bearer {login_new.json()['token']}"}

    # Old recovery key is now invalid
    replay_old_rk = reset_client.post(
        "/api/auth/password-reset/by-recovery-key",
        json={"username": "reset_alice", "recovery_key": rk, "new_password": "anotherpass"},
    )
    assert replay_old_rk.status_code == 400

    # Authenticated user can regenerate recovery key in settings
    regen_bad = reset_client.post(
        "/api/auth/recovery-key/regenerate",
        headers=auth_headers,
        json={"current_password": "wrongpw"},
    )
    assert regen_bad.status_code == 400
    regen_ok = reset_client.post(
        "/api/auth/recovery-key/regenerate",
        headers=auth_headers,
        json={"current_password": "newpass999"},
    )
    assert regen_ok.status_code == 200
    assert regen_ok.json()["recovery_key"].startswith("CLTH-")


def test_email_verification_code_password_reset_flow(reset_client: TestClient, monkeypatch):
    import backend.services.password_reset_service as prs

    reg = reset_client.post(
        "/api/auth/register",
        json={"username": "reset_bob", "password": "initpass1", "email": "bob@example.com"},
    )
    assert reg.status_code == 200

    captured: Dict[str, str] = {}

    def _fake_send_email(to_email: str, username: str, code: str):
        captured["to"] = to_email
        captured["username"] = username
        captured["code"] = code
        return True, "email"

    monkeypatch.setattr(prs, "_send_reset_email", _fake_send_email)

    # Wrong email rejected
    bad_email = reset_client.post(
        "/api/auth/password-reset/request",
        json={"username": "reset_bob", "email": "other@example.com"},
    )
    assert bad_email.status_code == 400

    # Correct email sends 6-digit code
    req_ok = reset_client.post(
        "/api/auth/password-reset/request",
        json={"username": "reset_bob", "email": "BOB@example.com"},
    )
    assert req_ok.status_code == 200, req_ok.text
    assert req_ok.json()["channel"] == "email"
    assert len(captured.get("code", "")) == 6

    # Immediate resend hits 60s cooldown
    req_cool = reset_client.post(
        "/api/auth/password-reset/request",
        json={"username": "reset_bob", "email": "bob@example.com"},
    )
    assert req_cool.status_code == 429

    # Wrong code rejected
    bad_code = reset_client.post(
        "/api/auth/password-reset/confirm",
        json={"username": "reset_bob", "code": "000000" if captured["code"] != "000000" else "111111", "new_password": "bobnewpass"},
    )
    assert bad_code.status_code == 400

    # Correct code resets password
    confirm_ok = reset_client.post(
        "/api/auth/password-reset/confirm",
        json={"username": "reset_bob", "code": captured["code"], "new_password": "bobnewpass"},
    )
    assert confirm_ok.status_code == 200, confirm_ok.text

    # Replaying used code fails
    replay = reset_client.post(
        "/api/auth/password-reset/confirm",
        json={"username": "reset_bob", "code": captured["code"], "new_password": "bobnewpass2"},
    )
    assert replay.status_code == 400

    # Login succeeds with new password
    login_r = reset_client.post("/api/auth/login", json={"username": "reset_bob", "password": "bobnewpass"})
    assert login_r.status_code == 200
