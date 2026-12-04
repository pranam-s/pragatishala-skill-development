"""Tests for app.config."""

import secrets

import pytest
from app.config import Settings, get_settings
from pydantic import SecretStr, ValidationError

# Random-looking 32+ char secrets (single repeated characters are rejected as
# low-entropy, so tests must use realistic keys).
VALID = {"jwt_secret_key": "Zk9xQ2wR7tY5uJ8mN3vP6bC4dF7gH1sL"}
PLACEHOLDERS = [
    "change-me-at-least-32-bytes-long",
    "change-me-generate-a-real-secret-with-secrets-token-urlsafe",
    "changeme-changeme-changeme-changeme",
    "your-256-bit-secret-your-256-bit-secret",
    "super-secret-key-super-secret-key-123",
    "my-secret-key-my-secret-key-123456",
    "dummy-signing-key-for-local-development-only",
]


def test_defaults() -> None:
    settings = Settings(**VALID)
    assert settings.app_name == "PragatiShala API"
    assert settings.database_url.startswith("sqlite+aiosqlite")
    assert settings.redis_url is None
    assert settings.redis_key_prefix == "pragatishala"
    assert settings.jwt_algorithm == "HS256"
    assert settings.access_token_expire_minutes == 30
    assert settings.refresh_token_expire_minutes == 7 * 24 * 60
    assert settings.cors_origins == ["http://localhost:5173", "http://127.0.0.1:5173"]
    assert settings.ai_provider == "auto"
    assert settings.openai_api_key is None
    assert settings.anthropic_api_key is None
    assert settings.market_cache_minutes == 24 * 60
    assert settings.sse_keepalive_seconds == 15.0
    assert settings.debug is False
    assert settings.cookie_secure is False
    assert settings.cookie_samesite == "lax"
    assert settings.cookie_domain is None
    assert settings.access_cookie_name == "pragatishala_access"
    assert settings.refresh_cookie_name == "pragatishala_refresh"
    assert settings.csrf_cookie_name == "pragatishala_csrf"
    assert settings.csrf_header_name == "X-CSRF-Token"
    assert settings.email_provider == "console"
    assert settings.smtp_port == 587
    assert settings.smtp_use_tls is True
    assert settings.require_email_verification is False
    assert settings.verification_token_expire_minutes == 24 * 60
    assert settings.reset_token_expire_minutes == 60


def test_missing_secret_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PRAGATISHALA_JWT_SECRET_KEY", raising=False)
    with pytest.raises(ValidationError, match="jwt_secret_key"):
        Settings(_env_file=None)  # type: ignore[call-arg]


def test_weak_secret_rejected() -> None:
    with pytest.raises(ValidationError, match="at least 32 bytes"):
        Settings(jwt_secret_key="short")


@pytest.mark.parametrize("placeholder", PLACEHOLDERS)
def test_placeholder_secret_rejected(placeholder: str) -> None:
    """A copied example value must never validate: it is publicly known."""
    with pytest.raises(ValidationError, match="publicly-known placeholder"):
        Settings(jwt_secret_key=placeholder)


def test_placeholder_with_different_case_or_padding_rejected() -> None:
    for variant in ("  CHANGE-ME-AT-LEAST-32-BYTES-LONG", "Change-Me-At-Least-32-Bytes-Long\n"):
        with pytest.raises(ValidationError, match="publicly-known placeholder"):
            Settings(jwt_secret_key=variant)


def test_decorated_placeholder_rejected() -> None:
    """Placeholders buried inside longer keys must still trip the denylist."""
    decorated = "1change-me-at-least-32-bytes-long2345678"
    assert len(decorated.encode()) >= 32
    with pytest.raises(ValidationError, match="publicly-known placeholder"):
        Settings(jwt_secret_key=decorated)


def test_random_32_byte_secrets_accepted() -> None:
    for generated in (secrets.token_urlsafe(32), secrets.token_hex(32), secrets.token_urlsafe(24)):
        settings = Settings(jwt_secret_key=generated)
        assert isinstance(settings.jwt_secret_key, SecretStr)


def test_distinct_chars_threshold_boundary() -> None:
    # 11 distinct chars, >= 32 bytes, Shannon entropy > 3.0 bits/char: only the
    # distinct-char floor (_MIN_SECRET_DISTINCT_CHARS = 12) rejects it.
    eleven = "0123456789a" * 3
    with pytest.raises(ValidationError, match="too few distinct characters"):
        Settings(jwt_secret_key=eleven)

    twelve = "0123456789ab" * 3
    settings = Settings(jwt_secret_key=twelve)
    assert isinstance(settings.jwt_secret_key, SecretStr)

    exact_32 = ("0123456789ab" * 2) + "01234567"
    assert len(exact_32.encode()) == 32
    assert isinstance(Settings(jwt_secret_key=exact_32).jwt_secret_key, SecretStr)


@pytest.mark.parametrize(
    "weak",
    [
        "x" * 32,
        "a" * 64,
        "ab" * 20,
        "passwordpasswordpasswordpasswordpassword",
    ],
)
def test_low_entropy_secret_rejected(weak: str) -> None:
    with pytest.raises(ValidationError, match="low-entropy"):
        Settings(jwt_secret_key=weak)


def test_low_entropy_message_names_the_failing_condition() -> None:
    # 13 distinct chars (passes the distinct floor) but a flat a-heavy
    # distribution (entropy ~2.3 bits/char): only the entropy branch fires.
    flat = "a" * 20 + "bcdefghijklm"
    with pytest.raises(ValidationError, match="too repetitive"):
        Settings(jwt_secret_key=flat)
    with pytest.raises(ValidationError, match="too few distinct characters"):
        Settings(jwt_secret_key="x" * 40)


def test_cors_origins_split_from_string() -> None:
    settings = Settings(**VALID, cors_origins="http://a.com, http://b.com ,,")
    assert settings.cors_origins == ["http://a.com", "http://b.com"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("access_token_expire_minutes", 0),
        ("access_token_expire_minutes", -5),
        ("refresh_token_expire_minutes", 0),
        ("verification_token_expire_minutes", 0),
        ("reset_token_expire_minutes", -1),
    ],
)
def test_token_ttl_must_be_positive(field: str, value: int) -> None:
    with pytest.raises(ValidationError, match="token expiry must be positive"):
        Settings(**VALID, **{field: value})


@pytest.mark.parametrize("port", [0, -1, 65536])
def test_smtp_port_must_be_valid_tcp_port(port: int) -> None:
    with pytest.raises(ValidationError, match="smtp_port must be between 1 and 65535"):
        Settings(**VALID, smtp_port=port)


def test_market_cache_must_be_non_negative() -> None:
    with pytest.raises(ValidationError, match="zero or positive"):
        Settings(**VALID, market_cache_minutes=-1)


def test_secret_is_secret() -> None:
    settings = Settings(**VALID)
    assert isinstance(settings.jwt_secret_key, SecretStr)
    assert VALID["jwt_secret_key"] not in str(settings)
    assert VALID["jwt_secret_key"] not in repr(settings)


def test_wildcard_cors_origin_rejected() -> None:
    with pytest.raises(ValidationError, match="cors_origins cannot contain '\\*'"):
        Settings(**VALID, cors_origins="*")


@pytest.mark.parametrize("field", ["ai_timeout_seconds", "sse_keepalive_seconds"])
@pytest.mark.parametrize("value", [0.0, -1.5])
def test_non_positive_seconds_rejected(field: str, value: float) -> None:
    with pytest.raises(ValidationError, match="must be positive"):
        Settings(**VALID, **{field: value})


def test_get_settings_caches(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PRAGATISHALA_JWT_SECRET_KEY", VALID["jwt_secret_key"])
    get_settings.cache_clear()
    first = get_settings()
    assert get_settings() is first
    get_settings.cache_clear()


def test_cookie_samesite_none_requires_secure() -> None:
    with pytest.raises(ValidationError, match="cookie_secure must be True"):
        Settings(**VALID, cookie_samesite="none", cookie_secure=False)

    settings = Settings(**VALID, cookie_samesite="none", cookie_secure=True)
    assert settings.cookie_samesite == "none"
    assert settings.cookie_secure is True


@pytest.mark.parametrize(
    "url",
    [
        "redis://127.0.0.1:6379/0",
        "rediss://:secret@cache.example.com:6380/2",
    ],
)
def test_valid_redis_url_accepted(url: str) -> None:
    settings = Settings(**VALID, redis_url=url)
    assert settings.redis_url == url


@pytest.mark.parametrize("blank", ["", "   "])
def test_blank_redis_url_coerced_to_none(blank: str) -> None:
    settings = Settings(**VALID, redis_url=blank)
    assert settings.redis_url is None


@pytest.mark.parametrize("bad_url", ["http://localhost:6379", "redis://", "localhost:6379"])
def test_invalid_redis_url_rejected(bad_url: str) -> None:
    with pytest.raises(ValidationError, match="redis:// or rediss://"):
        Settings(**VALID, redis_url=bad_url)


def test_redis_key_prefix_validation() -> None:
    assert Settings(**VALID, redis_key_prefix="  custom  ").redis_key_prefix == "custom"
    with pytest.raises(ValidationError, match="redis_key_prefix must not be empty"):
        Settings(**VALID, redis_key_prefix="   ")
