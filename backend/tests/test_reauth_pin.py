"""Run from backend/:  python -m unittest tests.test_reauth_pin"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi import HTTPException  # noqa: E402
from jose import jwt  # noqa: E402

import auth  # noqa: E402
import models  # noqa: E402
from routers.auth import LOCKOUT_MINUTES, MAX_FAILED_ATTEMPTS, reauth_pin  # noqa: E402
from schemas import ReauthPinRequest  # noqa: E402


class ReauthPinTest(unittest.TestCase):
    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        from database import Base

        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner One", email="o@example.com", password_hash="x",
                             pin_hash=auth.hash_pin("1111")))
        db.add(models.MayAri(id=2, full_name="Owner Two", email="p@example.com", password_hash="x",
                             pin_hash=auth.hash_pin("2222")))
        for kid, pin in ((1, "3333"), (2, "4444")):
            db.add(models.Kahera(id=kid, owner_id=1, full_name=f"Kahera {kid}", pin_hash=auth.hash_pin(pin)))
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()

    def call(self, **kw):
        db = self.Session()
        try:
            return reauth_pin(ReauthPinRequest(**kw), db=db)
        finally:
            db.close()

    def claims(self, result):
        return jwt.decode(result["access_token"], auth.SECRET_KEY, algorithms=[auth.ALGORITHM])

    def test_owner_unlocks_with_own_pin(self):
        out = self.call(role="owner", owner_id="TH-MA-0001", pin="1111")
        self.assertEqual((out["role"], out["owner_id"]), ("owner", "TH-MA-0001"))
        claims = self.claims(out)
        self.assertEqual((claims["sub"], claims["role"]), ("1", "owner"))

    def test_kahera_unlocks_with_own_pin_and_token_is_cashier_scoped_to_store(self):
        out = self.call(role="cashier", owner_id="TH-MA-0001", kahera_id="TH-KH-0001", pin="3333")
        claims = self.claims(out)
        self.assertEqual((claims["sub"], claims["role"], claims["owner_id"]), ("1", "cashier", 1))
        self.assertEqual(out["kahera_id"], "TH-KH-0001")

    def test_kahera_cannot_unlock_with_another_kaheras_or_the_owners_pin(self):
        for wrong in ("4444", "1111"):
            with self.assertRaises(HTTPException) as e:
                self.call(role="cashier", owner_id="TH-MA-0001", kahera_id="TH-KH-0001", pin=wrong)
            self.assertEqual(e.exception.status_code, 401)

    def test_other_store_and_missing_kahera_id(self):
        with self.assertRaises(HTTPException) as e:
            self.call(role="cashier", owner_id="TH-MA-0002", kahera_id="TH-KH-0001", pin="3333")
        self.assertEqual(e.exception.status_code, 404)
        with self.assertRaises(HTTPException) as e:
            self.call(role="cashier", owner_id="TH-MA-0001", pin="3333")
        self.assertEqual(e.exception.status_code, 400)

    def test_kahera_locked_after_five_wrong_pins(self):
        who = dict(role="cashier", owner_id="TH-MA-0001", kahera_id="TH-KH-0001")
        for _ in range(MAX_FAILED_ATTEMPTS - 1):
            with self.assertRaises(HTTPException) as e:
                self.call(pin="0000", **who)
            self.assertEqual(e.exception.status_code, 401)
        with self.assertRaises(HTTPException) as e:
            self.call(pin="0000", **who)
        self.assertEqual(e.exception.status_code, 429)
        with self.assertRaises(HTTPException) as e:
            self.call(pin="3333", **who)  # correct PIN is refused during lockout
        self.assertEqual(e.exception.status_code, 429)
        # the other Kahera in the same store is unaffected
        self.assertEqual(self.call(role="cashier", owner_id="TH-MA-0001", kahera_id="TH-KH-0002", pin="4444")["role"], "cashier")

    def test_owner_locked_after_five_wrong_pins_and_success_resets_counter(self):
        who = dict(role="owner", owner_id="TH-MA-0001")
        for _ in range(MAX_FAILED_ATTEMPTS - 1):
            with self.assertRaises(HTTPException):
                self.call(pin="0000", **who)
        self.call(pin="1111", **who)  # success clears the counter
        for _ in range(MAX_FAILED_ATTEMPTS - 1):
            with self.assertRaises(HTTPException) as e:
                self.call(pin="0000", **who)
            self.assertEqual(e.exception.status_code, 401)
        with self.assertRaises(HTTPException) as e:
            self.call(pin="0000", **who)
        self.assertEqual(e.exception.status_code, 429)
        with self.assertRaises(HTTPException) as e:
            self.call(pin="1111", **who)
        self.assertEqual(e.exception.status_code, 429)
        self.assertEqual(LOCKOUT_MINUTES, 15)


class OwnerLoginLockoutTest(unittest.TestCase):
    """POST /auth/login uses the same lockout as /auth/reauth-pin and Kahera login."""

    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        from database import Base

        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner One", email="o@example.com", password_hash="x",
                             pin_hash=auth.hash_pin("1111")))
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()

    def login(self, pin):
        from routers.auth import login
        from schemas import LoginRequest

        db = self.Session()
        try:
            return login(LoginRequest(owner_id="TH-MA-0001", pin=pin), db=db)
        finally:
            db.close()

    def test_five_wrong_pins_lock_and_correct_pin_is_refused_while_locked(self):
        for _ in range(MAX_FAILED_ATTEMPTS - 1):
            with self.assertRaises(HTTPException) as e:
                self.login("0000")
            self.assertEqual(e.exception.status_code, 401)
        with self.assertRaises(HTTPException) as e:
            self.login("0000")
        self.assertEqual(e.exception.status_code, 429)
        self.assertIn(str(LOCKOUT_MINUTES), e.exception.detail)
        with self.assertRaises(HTTPException) as e:
            self.login("1111")
        self.assertEqual(e.exception.status_code, 429)

    def test_success_resets_counter_and_lock_expires(self):
        from datetime import datetime, timedelta, timezone

        for _ in range(MAX_FAILED_ATTEMPTS - 1):
            with self.assertRaises(HTTPException):
                self.login("0000")
        self.assertEqual(self.login("1111").full_name, "Owner One")  # counter reset
        for _ in range(MAX_FAILED_ATTEMPTS):  # locks again after 5 fresh failures
            with self.assertRaises(HTTPException):
                self.login("0000")
        db = self.Session()  # pretend the 15 minutes have passed
        owner = db.get(models.MayAri, 1)
        owner.locked_until = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()
        db.close()
        self.assertEqual(self.login("1111").full_name, "Owner One")

    def test_lockout_is_shared_with_pin_reauth(self):
        for _ in range(MAX_FAILED_ATTEMPTS):
            with self.assertRaises(HTTPException):
                self.login("0000")
        db = self.Session()
        with self.assertRaises(HTTPException) as e:
            reauth_pin(ReauthPinRequest(role="owner", owner_id="TH-MA-0001", pin="1111"), db=db)
        db.close()
        self.assertEqual(e.exception.status_code, 429)


if __name__ == "__main__":
    unittest.main()
