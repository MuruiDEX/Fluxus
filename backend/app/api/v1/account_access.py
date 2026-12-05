"""Mailbox proof is required before creating an account or replacing credentials."""

import re
import secrets
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from starlette.concurrency import run_in_threadpool

from app.core.account_email import deliver_account_link, email_ready
from app.core.auth import check_client_contract
from app.core.auth_limits import limit_auth
from app.core.passwords import hash_password
from app.persistence.exceptions import new_id
from app.persistence.models.account_challenge import AccountChallenge
from app.persistence.models.auth_session import AuthSession
from app.persistence.models.user import User

router = APIRouter(dependencies=[Depends(check_client_contract)])
Purpose = Literal["verify", "reset"]


class EmailInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)

    @field_validator("email")
    @classmethod
    def normalize(cls, value: str) -> str:
        result = value.strip().lower()
        if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", result):
            raise ValueError("Enter a valid email address.")
        return result


class PasswordChallenge(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    password: str = Field(min_length=12, max_length=128)


class VerifyChallenge(PasswordChallenge):
    displayName: str = Field(min_length=1, max_length=200)

    @field_validator("displayName")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Enter a display name.")
        return value.strip()


def _digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def _invalid_link() -> HTTPException:
    return HTTPException(status_code=400, detail="This link is invalid, expired or already used.")


async def _issue(body: EmailInput, request: Request, background: BackgroundTasks, purpose: Purpose):
    settings = request.app.state.settings
    if not email_ready(settings):
        raise HTTPException(status_code=503, detail="Account email delivery is not configured.")
    await limit_auth(request, f"issue:{purpose}", body.email)
    token = secrets.token_urlsafe(32)
    async with request.app.state.session_factory() as session, session.begin():
        exists = await session.scalar(select(User.id).where(User.email == body.email))
        eligible = bool(exists) == (purpose == "reset")
        if eligible:
            session.add(
                AccountChallenge(
                    digest=_digest(token),
                    purpose=purpose,
                    email=body.email,
                    expires_at=datetime.now(UTC) + timedelta(minutes=30),
                )
            )
    if eligible:
        background.add_task(deliver_account_link, settings, body.email, purpose, token)
    return {"message": "If eligible, the address will receive a link."}


@router.post("/auth/register", status_code=202)
async def register(body: EmailInput, request: Request, background: BackgroundTasks):
    return await _issue(body, request, background, "verify")


@router.post("/auth/forgot-password", status_code=202)
async def forgot_password(body: EmailInput, request: Request, background: BackgroundTasks):
    return await _issue(body, request, background, "reset")


async def _consume(body: PasswordChallenge, request: Request, purpose: Purpose, name: str = ""):
    await limit_auth(request, f"consume:{purpose}")
    digest = _digest(body.token)
    factory = request.app.state.session_factory
    async with factory() as session:
        email = await session.scalar(
            select(AccountChallenge.email).where(
                AccountChallenge.digest == digest,
                AccountChallenge.purpose == purpose,
                AccountChallenge.expires_at > datetime.now(UTC),
            )
        )
    if email is None:
        raise _invalid_link()

    password_hash = await run_in_threadpool(hash_password, body.password)
    now = datetime.now(UTC)
    async with factory() as session, session.begin():
        # Serialize with login and other resets before consuming or revoking tokens.
        user = await session.scalar(select(User).where(User.email == email).with_for_update())
        consumed = await session.scalar(
            delete(AccountChallenge)
            .where(
                AccountChallenge.digest == digest,
                AccountChallenge.purpose == purpose,
                AccountChallenge.expires_at > now,
            )
            .returning(AccountChallenge.digest)
        )
        if consumed is None:
            raise _invalid_link()
        if purpose == "verify":
            # A concurrent registration from another valid link may have won.
            created = await session.scalar(
                insert(User)
                .values(
                    id=new_id(),
                    email=email,
                    password_hash=password_hash,
                    display_name=name,
                )
                .on_conflict_do_nothing(index_elements=[User.email])
                .returning(User.id)
            )
            if created is None:
                raise _invalid_link()
        else:
            if user is None:
                raise _invalid_link()
            user.password_hash = password_hash
            await session.execute(
                update(AuthSession)
                .where(
                    AuthSession.user_id == user.id,
                    AuthSession.revoked_at.is_(None),
                )
                .values(revoked_at=now)
            )
            await session.execute(
                delete(AccountChallenge).where(
                    AccountChallenge.email == email,
                    AccountChallenge.purpose == "reset",
                )
            )
    message = "Email verified. Sign in." if purpose == "verify" else "Password reset. Sign in."
    return {"message": message}


@router.post("/auth/verify-email")
async def verify_email(body: VerifyChallenge, request: Request):
    return await _consume(body, request, "verify", body.displayName)


@router.post("/auth/reset-password")
async def reset_password(body: PasswordChallenge, request: Request):
    return await _consume(body, request, "reset")
