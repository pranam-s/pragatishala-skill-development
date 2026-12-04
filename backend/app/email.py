"""Email delivery abstraction for verification and password recovery."""

import asyncio
import logging
import smtplib
from dataclasses import dataclass
from email.message import EmailMessage as StdlibEmailMessage
from typing import Protocol

from app.config import Settings

logger = logging.getLogger(__name__)


def _sanitize_log(value: str) -> str:
    """Strip CR/LF characters before writing user-supplied strings to logs."""
    return value.replace("\r", "").replace("\n", "")


def _reject_crlf(value: str, field_name: str) -> str:
    """Reject CR/LF characters to prevent SMTP email header injection."""
    if "\r" in value or "\n" in value:
        msg = f"{field_name} must not contain CR or LF characters"
        raise ValueError(msg)
    return value


@dataclass(frozen=True, slots=True)
class EmailMessage:
    """Plain-text email message payload."""

    to_email: str
    subject: str
    body_text: str


class EmailSender(Protocol):
    """Protocol implemented by all email delivery backends."""

    async def send(self, message: EmailMessage) -> None:
        """Deliver *message* asynchronously."""
        ...  # pragma: no cover


class ConsoleEmailSender:
    """Log sanitized email notices without exposing tokens or credentials."""

    async def send(self, message: EmailMessage) -> None:
        """Record that an email notice was queued without logging secrets."""
        logger.info(
            "Email notice queued for %s (subject=%r)",
            _sanitize_log(message.to_email),
            _sanitize_log(message.subject),
        )


class NoopEmailSender:
    """Discard outbound emails (useful when email delivery is disabled)."""

    async def send(self, message: EmailMessage) -> None:
        """No-op send implementation."""
        del message


class InMemoryEmailSender:
    """Capture outbound emails in memory for offline tests."""

    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []

    async def send(self, message: EmailMessage) -> None:
        """Append *message* to the in-memory outbox."""
        self.sent.append(message)

    def clear(self) -> None:
        """Remove all captured messages."""
        self.sent.clear()


class SmtpEmailSender:
    """Deliver plain-text emails over SMTP/SMTPS offloaded to a worker thread."""

    def __init__(
        self,
        *,
        host: str,
        port: int = 587,
        username: str = "",
        password: str | None = None,
        from_email: str = "noreply@pragatishala.local",
        use_tls: bool = True,
        timeout_seconds: float = 10.0,
    ) -> None:
        self.host = host
        self.port = port
        self.username = username
        self.password = password
        self.from_email = from_email
        self.use_tls = use_tls
        self.timeout_seconds = timeout_seconds

    def _send_sync(self, message: EmailMessage) -> None:
        mime = StdlibEmailMessage()
        mime["From"] = _reject_crlf(self.from_email, "from_email")
        mime["To"] = _reject_crlf(message.to_email, "to_email")
        mime["Subject"] = _reject_crlf(message.subject, "subject")
        mime.set_content(message.body_text)

        if self.use_tls and self.port == 465:
            with smtplib.SMTP_SSL(self.host, self.port, timeout=self.timeout_seconds) as client:
                self._login_and_send(client, mime)
            return

        with smtplib.SMTP(self.host, self.port, timeout=self.timeout_seconds) as client:
            if self.use_tls:
                client.ehlo()
                client.starttls()
                client.ehlo()
            self._login_and_send(client, mime)

    def _login_and_send(self, client: smtplib.SMTP, mime: StdlibEmailMessage) -> None:
        if self.username and self.password is not None:
            client.login(self.username, self.password)
        client.send_message(mime)

    async def send(self, message: EmailMessage) -> None:
        """Offload blocking SMTP I/O to a worker thread."""
        await asyncio.to_thread(self._send_sync, message)


def build_email_sender(settings: Settings) -> EmailSender:
    """Instantiate the configured :class:`EmailSender` implementation."""
    if settings.email_provider == "noop":
        return NoopEmailSender()
    if settings.email_provider == "smtp":
        host = settings.smtp_host.strip()
        if not host:
            msg = "PRAGATISHALA_SMTP_HOST must be set when email_provider='smtp'"
            raise ValueError(msg)
        password = settings.smtp_password.get_secret_value() if settings.smtp_password else None
        return SmtpEmailSender(
            host=host,
            port=settings.smtp_port,
            username=settings.smtp_username,
            password=password,
            from_email=settings.smtp_from_email,
            use_tls=settings.smtp_use_tls,
        )
    return ConsoleEmailSender()
