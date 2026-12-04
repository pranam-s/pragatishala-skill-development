/**
 * Authentication context: session bootstrap, login, registration, logout.
 *
 * Tokens live in localStorage. This keeps sessions alive across reloads for a
 * local-first SPA; the trade-off (readable by JS in the page) is accepted for
 * this MVP because the API is same-machine in development. Documented in
 * docs/adr/0002-authentication.md.
 */

import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { RegisterPayload } from "../api/client";
import {
  ApiError,
  api,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  onAuthCleared,
  setTokens,
} from "../api/client";
import type { User } from "../api/types";

interface AuthState {
  user: User | null;
  /** True until the stored token (if any) has been checked once. */
  initializing: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (payload: RegisterPayload) => Promise<User>;
  updateProfile: (
    payload: Partial<Pick<User, "full_name" | "target_role" | "experience_level">>,
  ) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    return onAuthCleared(() => {
      setUser(null);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      if (!getAccessToken() && !getRefreshToken()) {
        if (!cancelled) setInitializing(false);
        return;
      }
      try {
        const me = await api.me();
        if (!cancelled) setUser(me);
      } catch (cause) {
        if (
          !cancelled &&
          cause instanceof ApiError &&
          (cause.status === 401 || cause.status === 403)
        ) {
          clearTokens();
        }
      } finally {
        if (!cancelled) setInitializing(false);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const tokens = await api.login(email, password);
    setTokens(tokens);
    try {
      const me = await api.me();
      setUser(me);
      return me;
    } catch (cause) {
      clearTokens();
      throw cause;
    }
  }, []);

  const register = useCallback(async (payload: RegisterPayload) => {
    const created = await api.register(payload);
    // Log the freshly created user in so they land on their dashboard.
    const tokens = await api.login(payload.email, payload.password);
    setTokens(tokens);
    try {
      const me = await api.me();
      setUser(me);
      return created;
    } catch (cause) {
      clearTokens();
      throw cause;
    }
  }, []);

  const updateProfile = useCallback(
    async (payload: Partial<Pick<User, "full_name" | "target_role" | "experience_level">>) => {
      const updated = await api.updateProfile(payload);
      setUser(updated);
      return updated;
    },
    [],
  );

  const logout = useCallback(async () => {
    const refreshToken = getRefreshToken();
    try {
      if (getAccessToken() || refreshToken) {
        await api.logout(refreshToken);
      }
    } catch {
      // Best-effort server revocation; always clear local session state.
    } finally {
      clearTokens();
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({ user, initializing, login, register, updateProfile, logout }),
    [user, initializing, login, register, updateProfile, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }
  return context;
}
