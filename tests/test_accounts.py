"""Guest chat and email account tests.

Account tests need a disposable PostgreSQL database in TEST_DATABASE_URL and are skipped without one.
"""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

import api
import server as core

PASSWORD = "correct horse battery"
BASE_ENVIRONMENT = {
    "GOOGLE_CLIENT_ID": "",
    "GOOGLE_CLIENT_SECRET": "",
    "GOOGLE_REDIRECT_URI": "",
    "SECONDBRAIN_ACCESS_TOKEN": "",
    "OPENAI_API_KEY": "",
            "GEMINI_API_KEY": "",
    "RENDER": "",
    "REQUIRE_GOOGLE_AUTH": "",
    "ENABLE_PASSWORD_LOGIN": "1",
    "ENABLE_GUEST_CHAT": "",
    "ENABLE_REMINDER_SCHEDULER": "0",
    "SECONDBRAIN_SECURE_COOKIE": "",
}


class PasswordHashTests(unittest.TestCase):
    def test_hashes_are_salted_and_verified(self):
        first, second = core.hash_password(PASSWORD), core.hash_password(PASSWORD)
        self.assertNotEqual(first, second)
        self.assertNotIn(PASSWORD, first)
        self.assertTrue(core.password_matches(PASSWORD, first))
        self.assertFalse(core.password_matches("wrong password", first))
        self.assertFalse(core.password_matches(PASSWORD, None))


class GuestChatTests(unittest.TestCase):
    """Guests never touch the database, so these run without one."""

    def setUp(self):
        self.environment = patch.dict(os.environ, {**BASE_ENVIRONMENT, "DATABASE_URL": "postgresql://unused.invalid/db"})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        core.RATE_EVENTS.clear()
        self.client = TestClient(api.app)

    def test_guest_can_chat_but_cannot_reach_saved_data(self):
        status = self.client.get("/api/auth/status").json()
        self.assertEqual(
            (status["required"], status["authenticated"], status["password"], status["guest_chat"]),
            (True, False, True, True),
        )
        with patch("server.load_notes") as notes, patch("server.load_tasks") as tasks:
            answer = self.client.post("/api/chat", json={"query": "Hello BOB"})
        self.assertEqual(answer.status_code, 200)
        self.assertTrue(answer.json()["answer"])
        notes.assert_not_called()
        tasks.assert_not_called()
        for path in ("/api/notes", "/api/tasks", "/api/profile"):
            self.assertEqual(self.client.get(path).status_code, 401, path)
        self.assertEqual(self.client.post("/api/tasks", json={"title": "No"}).status_code, 401)

    def test_google_can_be_hidden_without_removing_its_settings(self):
        google = {key: "value" for key in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI")}
        with patch.dict(os.environ, google):
            self.assertTrue(self.client.get("/api/auth/status").json()["google"])
            with patch.dict(os.environ, {"ENABLE_GOOGLE_LOGIN": "0"}):
                status = self.client.get("/api/auth/status").json()
                self.assertEqual((status["google"], status["password"], status["guest_chat"]), (False, True, True))
                self.assertEqual(self.client.get("/api/auth/google", follow_redirects=False).status_code, 404)

    def test_guest_chat_is_rate_limited_and_can_be_disabled(self):
        for _ in range(30):
            self.assertEqual(self.client.post("/api/chat", json={"query": "Hello"}).status_code, 200)
        blocked = self.client.post("/api/chat", json={"query": "Hello"})
        self.assertEqual(blocked.status_code, 429)
        self.assertGreater(int(blocked.headers["Retry-After"]), 0)
        with patch.dict(os.environ, {"ENABLE_GUEST_CHAT": "0"}):
            self.assertEqual(self.client.post("/api/chat", json={"query": "Hello"}).status_code, 401)


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL"), "TEST_DATABASE_URL is not set")
class AccountTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        environment = patch.dict(os.environ, {**BASE_ENVIRONMENT, "DATABASE_URL": os.environ["TEST_DATABASE_URL"]})
        environment.start()
        self.addCleanup(environment.stop)
        core.RATE_EVENTS.clear()
        core.initialize_database()
        self.email = f"{uuid4().hex}@example.com"

    def sign_up(self, email=None):
        client = TestClient(api.app)
        response = client.post("/api/auth/signup", json={"email": email or self.email, "password": PASSWORD, "display_name": "Bob Fan"})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        return client

    def test_sign_up_save_sign_out_and_sign_in_again(self):
        client = self.sign_up()
        profile = client.get("/api/profile").json()
        self.assertEqual((profile["email"], profile["display_name"], profile["sign_in_method"]), (self.email, "Bob Fan", "password"))
        self.assertNotIn("password_hash", profile)
        self.assertEqual(client.post("/api/notes", json={"title": "Beta", "content": "Launch on Friday."}).status_code, 201)
        client.post("/api/auth/logout")
        self.assertEqual(client.get("/api/notes").status_code, 401)
        signed_in = client.post("/api/auth/signin", json={"email": self.email.upper(), "password": PASSWORD})
        self.assertEqual(signed_in.status_code, 200)
        self.assertEqual(client.get("/api/notes").json()["notes"][0]["title"], "Beta")

    def test_accounts_and_guests_cannot_see_each_others_notes(self):
        owner = self.sign_up()
        owner.post("/api/notes", json={"title": "Private launch", "content": "Zanzibar is the codename."})
        other = self.sign_up(f"{uuid4().hex}@example.com")
        self.assertEqual(other.get("/api/notes").json()["notes"], [])
        question = {"query": "What is the Zanzibar codename?"}
        self.assertIn("Zanzibar", str(owner.post("/api/chat", json=question).json()["sources"]) + owner.post("/api/chat", json=question).json()["answer"])
        for client in (other, TestClient(api.app)):
            self.assertNotIn("Private launch", client.post("/api/chat", json=question).text)

    def test_bad_credentials_and_duplicates_are_rejected(self):
        self.sign_up()
        client = TestClient(api.app)
        duplicate = client.post("/api/auth/signup", json={"email": self.email.upper(), "password": PASSWORD})
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(client.post("/api/auth/signup", json={"email": "nope", "password": PASSWORD}).status_code, 400)
        self.assertEqual(client.post("/api/auth/signup", json={"email": "a@example.com", "password": "short"}).status_code, 400)
        wrong = client.post("/api/auth/signin", json={"email": self.email, "password": "wrong password"})
        unknown = client.post("/api/auth/signin", json={"email": "nobody@example.com", "password": PASSWORD})
        self.assertEqual((wrong.status_code, unknown.status_code), (401, 401))
        self.assertEqual(wrong.json(), unknown.json())

    def test_repeated_failures_lock_sign_in(self):
        self.sign_up()
        client = TestClient(api.app)
        for _ in range(core.LOGIN_MAX_ATTEMPTS):
            self.assertEqual(client.post("/api/auth/signin", json={"email": self.email, "password": "wrong password"}).status_code, 401)
        self.assertEqual(client.post("/api/auth/signin", json={"email": self.email, "password": PASSWORD}).status_code, 429)

    def test_google_and_password_accounts_stay_separate(self):
        self.sign_up()
        with core.db_connect() as connection:
            password_id = connection.execute("SELECT id FROM bob_users WHERE email = %s", (self.email,)).fetchone()[0]
        google_id = core.create_google_user({"sub": uuid4().hex, "email": self.email, "name": "Google User"})
        self.assertNotEqual(google_id, password_id)
        self.assertEqual(core.load_profile(google_id)["sign_in_method"], "google")
        self.assertIsNone(core.create_password_user(self.email, PASSWORD, "Again"))


if __name__ == "__main__":
    unittest.main()
