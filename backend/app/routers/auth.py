"""Authentication endpoints: register, login (OAuth2 password flow), refresh, logout."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Response, status
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm

from app.deps import CurrentUser, SessionDep
from app.schemas import LogoutRequest, RefreshRequest, RegisterRequest, TokenPair, UserRead
from app.services import (
    AlreadyRegisteredError,
    InvalidCredentialsError,
    authenticate_user,
    issue_token_pair,
    logout_tokens,
    register_user,
    rotate_refresh_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])

_oauth2_optional = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


@router.post("/register", response_model=UserRead, status_code=status.HTTP_201_CREATED)
async def register(payload: RegisterRequest, session: SessionDep) -> UserRead:
    """Create a new account."""
    try:
        user = await register_user(session, payload)
    except AlreadyRegisteredError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    return UserRead.model_validate(user)


@router.post("/login", response_model=TokenPair)
async def login(
    form: Annotated[OAuth2PasswordRequestForm, Depends()], session: SessionDep
) -> TokenPair:
    """Exchange email + password for a token pair (OAuth2 password flow)."""
    try:
        user = await authenticate_user(session, form.username, form.password)
    except InvalidCredentialsError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    return await issue_token_pair(session, user.id)


@router.post("/refresh", response_model=TokenPair)
async def refresh(payload: RefreshRequest, session: SessionDep) -> TokenPair:
    """Exchange a valid refresh token for a fresh rotated token pair."""
    try:
        return await rotate_refresh_token(session, payload.refresh_token)
    except InvalidCredentialsError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="invalid or expired refresh token",
        ) from exc


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    session: SessionDep,
    payload: Annotated[LogoutRequest | None, Body()] = None,
    token: Annotated[str | None, Depends(_oauth2_optional)] = None,
) -> Response:
    """Revoke the supplied refresh token or all active tokens for the user."""
    await logout_tokens(
        session,
        refresh_token=payload.refresh_token if payload is not None else None,
        bearer_token=token,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/me", response_model=UserRead)
async def whoami(current_user: CurrentUser) -> UserRead:
    """Return the authenticated user (sanity endpoint for clients)."""
    return UserRead.model_validate(current_user)
