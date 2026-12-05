from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import randbelow

from fastapi import HTTPException, Request
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert

from app.persistence.models.account_challenge import AccountChallenge, AuthRateBucket


async def limit_auth(request: Request, action: str, subject: str | None = None) -> None:
    settings = request.app.state.settings
    seconds = max(1, settings.login_window_seconds)
    limit = max(1, settings.login_max_attempts)
    now = datetime.now(UTC)
    window = int(now.timestamp()) // seconds
    expires = datetime.fromtimestamp((window + 1) * seconds, UTC)
    client = request.client.host if request.client else "unknown"
    keys = [(f"ip:{client}", limit * 10)]
    if subject is not None:
        keys.append((f"subject:{subject}", limit))

    factory = getattr(request.app.state, "session_factory", None)
    if factory is None:
        raise HTTPException(status_code=503, detail="Account storage unavailable.")
    blocked = False
    async with factory() as session, session.begin():
        if randbelow(64) == 0:
            await session.execute(
                delete(AuthRateBucket).where(AuthRateBucket.expires_at < now - timedelta(hours=1))
            )
            await session.execute(
                delete(AccountChallenge).where(AccountChallenge.expires_at <= now)
            )
        for dimension, cap in keys:
            key = sha256(f"{action}:{window}:{dimension}".encode()).hexdigest()
            stmt = insert(AuthRateBucket).values(key=key, expires_at=expires, hits=1)
            hits = await session.scalar(
                stmt.on_conflict_do_update(
                    index_elements=[AuthRateBucket.key],
                    set_={"hits": AuthRateBucket.hits + 1},
                    where=AuthRateBucket.hits < cap,
                ).returning(AuthRateBucket.hits)
            )
            if hits is None:
                blocked = True
                break
    if blocked:
        retry_after = str(max(1, int((expires - now).total_seconds())))
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Try again later.",
            headers={"Retry-After": retry_after},
        )
