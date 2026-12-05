"""Delivery is intentionally outside database transactions and HTTP responses."""

import json
import logging
import smtplib
import ssl
from email.message import EmailMessage
from pathlib import Path
from uuid import uuid4

from app.core.config import Settings

log = logging.getLogger(__name__)


def email_ready(settings: Settings) -> bool:
    from urllib.parse import urlsplit

    try:
        origin = urlsplit(settings.account_public_origin)
    except ValueError:
        return False
    if (
        not origin.hostname
        or origin.username
        or origin.password
        or origin.path not in ("", "/")
        or origin.query
        or origin.fragment
        or (
            origin.scheme != "https"
            and (
                settings.environment == "prod"
                or origin.scheme != "http"
                or origin.hostname not in ("127.0.0.1", "localhost")
            )
        )
    ):
        return False
    if settings.account_email_transport == "outbox":
        return settings.environment in ("local", "test") and bool(settings.account_outbox_path)
    return settings.account_email_transport == "smtp" and bool(
        settings.account_smtp_host and settings.account_email_sender
    )


def deliver_account_link(settings: Settings, recipient: str, purpose: str, token: str) -> None:
    link = f"{settings.account_public_origin.rstrip('/')}/account-access#{purpose}={token}"
    try:
        if settings.account_email_transport == "outbox":
            folder = Path(settings.account_outbox_path)
            folder.mkdir(exist_ok=True, parents=True)
            path = folder / f"{uuid4().hex}.json"
            path.write_text(
                json.dumps({"to": recipient, "purpose": purpose, "link": link}), encoding="utf-8"
            )
            return
        message = EmailMessage()
        message["From"] = settings.account_email_sender
        message["To"] = recipient
        message["Subject"] = (
            "Verify your Fluxus email" if purpose == "verify" else "Reset Fluxus password"
        )
        message.set_content(
            f"Open this time-limited link: {link}\nIf you did not request it, ignore it."
        )
        with smtplib.SMTP_SSL(
            settings.account_smtp_host,
            settings.account_smtp_port,
            timeout=10,
            context=ssl.create_default_context(),
        ) as smtp:
            if settings.account_smtp_username:
                smtp.login(
                    settings.account_smtp_username,
                    settings.account_smtp_password.get_secret_value(),
                )
            smtp.send_message(message)
    except (OSError, ValueError, smtplib.SMTPException):
        # Mail servers can include addresses, content or credentials in exceptions.
        log.warning("account email delivery failed", extra={"context": {"purpose": purpose}})
