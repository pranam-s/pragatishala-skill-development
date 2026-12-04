"""Tests for email sender implementations and configuration builder."""

import logging
from typing import Any

import pytest
from app.config import Settings
from app.email import (
    ConsoleEmailSender,
    EmailMessage,
    InMemoryEmailSender,
    NoopEmailSender,
    SmtpEmailSender,
    build_email_sender,
)

VALID_SECRET = "Zk9xQ2wR7tY5uJ8mN3vP6bC4dF7gH1sL"


async def test_console_email_sender_sanitizes_logs_and_hides_tokens(
    caplog: pytest.LogCaptureFixture,
) -> None:
    sender = ConsoleEmailSender()
    msg = EmailMessage(
        to_email="learner@example.com\r\n",
        subject="Verify\naccount",
        body_text="Secret link: http://localhost/verify-email?token=super-secret-token",
    )
    with caplog.at_level(logging.INFO, logger="app.email"):
        await sender.send(msg)

    assert len(caplog.records) == 1
    log_text = caplog.records[0].getMessage()
    assert "learner@example.com" in log_text
    assert "\r" not in log_text
    assert "\n" not in log_text
    assert "super-secret-token" not in log_text


async def test_noop_and_in_memory_email_senders() -> None:
    noop = NoopEmailSender()
    msg = EmailMessage(to_email="a@b.com", subject="Hi", body_text="Body")
    await noop.send(msg)

    mem = InMemoryEmailSender()
    await mem.send(msg)
    assert mem.sent == [msg]
    mem.clear()
    assert mem.sent == []


async def test_smtp_email_sender_starttls_and_ssl(monkeypatch: pytest.MonkeyPatch) -> None:
    events: list[tuple[str, Any]] = []

    class _FakeSMTP:
        def __init__(self, host: str, port: int, timeout: float = 10.0) -> None:
            events.append(("init", (host, port, timeout)))

        def __enter__(self) -> "_FakeSMTP":
            return self

        def __exit__(self, *args: object) -> None:
            events.append(("exit", None))

        def ehlo(self) -> None:
            events.append(("ehlo", None))

        def starttls(self) -> None:
            events.append(("starttls", None))

        def login(self, username: str, password: str) -> None:
            events.append(("login", (username, password)))

        def send_message(self, mime: Any) -> None:
            events.append(("send_message", (mime["From"], mime["To"], mime["Subject"])))

    class _FakeSMTPSSL(_FakeSMTP):
        pass

    monkeypatch.setattr("app.email.smtplib.SMTP", _FakeSMTP)
    monkeypatch.setattr("app.email.smtplib.SMTP_SSL", _FakeSMTPSSL)

    sender_tls = SmtpEmailSender(
        host="smtp.example.com",
        port=587,
        username="mailer",
        password="pw",
        from_email="noreply@example.com",
        use_tls=True,
    )
    await sender_tls.send(
        EmailMessage(to_email="u@example.com", subject="Verify", body_text="Hello")
    )
    assert ("starttls", None) in events
    assert ("login", ("mailer", "pw")) in events
    assert ("send_message", ("noreply@example.com", "u@example.com", "Verify")) in events

    events.clear()
    sender_ssl = SmtpEmailSender(
        host="smtp.example.com",
        port=465,
        use_tls=True,
    )
    await sender_ssl.send(EmailMessage(to_email="u@example.com", subject="Reset", body_text="Hi"))
    assert events[0] == ("init", ("smtp.example.com", 465, 10.0))
    assert ("starttls", None) not in events
    assert not any(ev[0] == "login" for ev in events)

    events.clear()
    sender_plain = SmtpEmailSender(host="localhost", port=1025, use_tls=False)
    await sender_plain.send(EmailMessage(to_email="u@example.com", subject="Test", body_text="Ok"))
    assert ("starttls", None) not in events


async def test_smtp_email_sender_rejects_header_injection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_connect(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("SMTP connection must not open for injected headers")

    monkeypatch.setattr("app.email.smtplib.SMTP", fail_connect)
    monkeypatch.setattr("app.email.smtplib.SMTP_SSL", fail_connect)

    sender = SmtpEmailSender(host="smtp.example.com", port=587, use_tls=True)
    with pytest.raises(ValueError, match="to_email must not contain CR or LF"):
        await sender.send(
            EmailMessage(
                to_email="u@example.com\r\nBcc: evil@example.com",
                subject="Verify",
                body_text="Hello",
            )
        )
    with pytest.raises(ValueError, match="subject must not contain CR or LF"):
        await sender.send(
            EmailMessage(
                to_email="u@example.com",
                subject="Verify\nBcc: evil@example.com",
                body_text="Hello",
            )
        )
    bad_from = SmtpEmailSender(
        host="smtp.example.com",
        port=587,
        from_email="noreply@example.com\r\nBcc: evil@example.com",
    )
    with pytest.raises(ValueError, match="from_email must not contain CR or LF"):
        await bad_from.send(
            EmailMessage(to_email="u@example.com", subject="Verify", body_text="Hello")
        )


def test_build_email_sender_selects_configured_provider() -> None:
    assert isinstance(
        build_email_sender(Settings(jwt_secret_key=VALID_SECRET, email_provider="console")),
        ConsoleEmailSender,
    )
    assert isinstance(
        build_email_sender(Settings(jwt_secret_key=VALID_SECRET, email_provider="noop")),
        NoopEmailSender,
    )
    smtp = build_email_sender(
        Settings(
            jwt_secret_key=VALID_SECRET,
            email_provider="smtp",
            smtp_host="smtp.example.com",
            smtp_password="smtp-password-123",
        )
    )
    assert isinstance(smtp, SmtpEmailSender)
    assert smtp.password == "smtp-password-123"

    with pytest.raises(ValueError, match="PRAGATISHALA_SMTP_HOST"):
        build_email_sender(Settings(jwt_secret_key=VALID_SECRET, email_provider="smtp"))
