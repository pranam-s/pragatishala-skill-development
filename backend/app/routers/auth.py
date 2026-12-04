"""Authentication, CSRF, email verification, and password-recovery endpoints."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm

from app.config import Settings, get_settings
from app.deps import (
    CurrentUser,
    EmailSenderDep,
    OptionalCurrentUser,
    OptionalOAuth2Bearer,
    SessionDep,
    verify_csrf_token,
)
from app.schemas import (
    CsrfTokenResponse,
    ForgotPasswordRequest,
    LogoutRequest,
    MessageResponse,
    RefreshRequest,
    RegisterRequest,
    ResetPasswordRequest,
    TokenPair,
    UserRead,
    VerifyEmailConfirmRequest,
    VerifyEmailRequestRequest,
)
from app.security import generate_csrf_token
from app.services import (
    AlreadyRegisteredError,
    EmailNotVerifiedError,
    InvalidActionTokenError,
    InvalidCredentialsError,
    authenticate_user,
    issue_token_pair,
    logout_tokens,
    register_user,
    request_email_verification,
    request_password_reset,
    reset_password_with_token,
    rotate_refresh_token,
    verify_email_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])

_REFRESH_COOKIE_PATH = "/api/v1/auth"


def _set_csrf_cookie(response: Response, value: str, settings: Settings) -> None:
    response.set_cookie(
        key=settings.csrf_cookie_name,
        value=value,
        max_age=settings.refresh_token_expire_minutes * 60,
        path="/",
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=False,
        samesite=settings.cookie_samesite,
    )


def set_auth_cookies(response: Response, tokens: TokenPair, settings: Settings) -> None:
    """Attach HttpOnly access/refresh cookies and a readable double-submit CSRF cookie."""
    refresh_ttl = settings.refresh_token_expire_minutes * 60
    response.set_cookie(
        key=settings.access_cookie_name,
        value=tokens.access_token,
        max_age=settings.access_token_expire_minutes * 60,
        path="/",
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite=settings.cookie_samesite,
    )
    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=tokens.refresh_token,
        max_age=refresh_ttl,
        path=_REFRESH_COOKIE_PATH,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite=settings.cookie_samesite,
    )
    _set_csrf_cookie(response, generate_csrf_token(), settings)


def clear_auth_cookies(response: Response, settings: Settings) -> None:
    """Expire access, refresh, and CSRF cookies on sign-out or password reset."""
    response.delete_cookie(
        key=settings.access_cookie_name,
        path="/",
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite=settings.cookie_samesite,
    )
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        path=_REFRESH_COOKIE_PATH,
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=True,
        samesite=settings.cookie_samesite,
    )
    response.delete_cookie(
        key=settings.csrf_cookie_name,
        path="/",
        domain=settings.cookie_domain,
        secure=settings.cookie_secure,
        httponly=False,
        samesite=settings.cookie_samesite,
    )


@router.get("/csrf", response_model=CsrfTokenResponse)
async def get_csrf_token(request: Request, response: Response) -> CsrfTokenResponse:
    """Return the active double-submit CSRF token, issuing the cookie if missing."""
    settings = get_settings()
    token = request.cookies.get(settings.csrf_cookie_name)
    if not token:
        token = generate_csrf_token()
        _set_csrf_cookie(response, token, settings)
    return CsrfTokenResponse(csrf_token=token)


@router.post("/register", response_model=UserRead, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    session: SessionDep,
    email_sender: EmailSenderDep,
) -> UserRead:
    """Create a new account and dispatch a best-effort verification email."""
    try:
        user = await register_user(session, payload)
    except AlreadyRegisteredError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    await request_email_verification(session, email_sender, user=user)
    return UserRead.model_validate(user)


@router.post("/login", response_model=TokenPair)
async def login(
    form: Annotated[OAuth2PasswordRequestForm, Depends()],
    session: SessionDep,
    response: Response,
) -> TokenPair:
    """Exchange email + password for HttpOnly auth cookies and a bearer token pair."""
    try:
        user = await authenticate_user(session, form.username, form.password)
    except InvalidCredentialsError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except EmailNotVerifiedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="email address is not verified",
        ) from exc
    pair = await issue_token_pair(session, user.id)
    set_auth_cookies(response, pair, get_settings())
    return pair


@router.post("/refresh", response_model=TokenPair)
async def refresh(
    request: Request,
    response: Response,
    session: SessionDep,
    payload: Annotated[RefreshRequest | None, Body()] = None,
) -> TokenPair:
    """Exchange a valid refresh token (JSON body or HttpOnly cookie) for a fresh rotated pair."""
    settings = get_settings()
    if payload is not None and payload.refresh_token is not None:
        raw_refresh = payload.refresh_token
    else:
        cookie_refresh = request.cookies.get(settings.refresh_cookie_name)
        if not cookie_refresh:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="invalid or expired refresh token",
            )
        verify_csrf_token(request)
        raw_refresh = cookie_refresh
    try:
        pair = await rotate_refresh_token(session, raw_refresh)
    except InvalidCredentialsError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="invalid or expired refresh token",
        ) from exc
    set_auth_cookies(response, pair, settings)
    return pair


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    session: SessionDep,
    payload: Annotated[LogoutRequest | None, Body()] = None,
    token: OptionalOAuth2Bearer = None,
) -> Response:
    """Revoke the supplied refresh token or all active tokens for the user and clear cookies."""
    settings = get_settings()
    body_refresh = (
        payload.refresh_token if payload is not None and payload.refresh_token is not None else None
    )
    cookie_access = request.cookies.get(settings.access_cookie_name)
    cookie_refresh = request.cookies.get(settings.refresh_cookie_name)

    if body_refresh is None and token is None and (cookie_access or cookie_refresh):
        verify_csrf_token(request)

    effective_refresh = (
        body_refresh if body_refresh is not None else (cookie_refresh if token is None else None)
    )
    effective_bearer = token if token is not None else cookie_access
    await logout_tokens(
        session,
        refresh_token=effective_refresh,
        bearer_token=effective_bearer,
    )
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_auth_cookies(resp, settings)
    return resp


@router.get("/me", response_model=UserRead)
async def whoami(current_user: CurrentUser) -> UserRead:
    """Return the authenticated user (sanity endpoint for clients)."""
    return UserRead.model_validate(current_user)


@router.post(
    "/verify-email/request",
    response_model=MessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def request_verify_email(
    session: SessionDep,
    email_sender: EmailSenderDep,
    current_user: OptionalCurrentUser,
    payload: Annotated[VerifyEmailRequestRequest | None, Body()] = None,
) -> MessageResponse:
    """Send an email verification link for the signed-in user or supplied email."""
    email = payload.email if payload is not None else None
    if current_user is None and email is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    await request_email_verification(session, email_sender, user=current_user, email=email)
    return MessageResponse(
        message="If an unverified account matches that email, a verification link has been sent."
    )


@router.post("/verify-email", response_model=MessageResponse)
async def verify_email(
    payload: VerifyEmailConfirmRequest,
    session: SessionDep,
) -> MessageResponse:
    """Verify an account's email address using a single-use token."""
    try:
        await verify_email_token(session, payload.token)
    except InvalidActionTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="invalid or expired token",
        ) from exc
    return MessageResponse(message="Email address verified.")


@router.post(
    "/forgot-password",
    response_model=MessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def forgot_password(
    payload: ForgotPasswordRequest,
    session: SessionDep,
    email_sender: EmailSenderDep,
) -> MessageResponse:
    """Send a password reset link if an account exists for the supplied email."""
    await request_password_reset(session, email_sender, payload.email)
    return MessageResponse(
        message="If an account matches that email, a password reset link has been sent."
    )


@router.post("/reset-password", response_model=MessageResponse)
async def reset_password(
    payload: ResetPasswordRequest,
    session: SessionDep,
    response: Response,
) -> MessageResponse:
    """Reset the user's password with a single-use token, revoking all sessions."""
    try:
        await reset_password_with_token(session, payload.token, payload.new_password)
    except InvalidActionTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="invalid or expired token",
        ) from exc
    clear_auth_cookies(response, get_settings())
    return MessageResponse(
        message="Password has been reset. Please sign in with your new password."
    )
