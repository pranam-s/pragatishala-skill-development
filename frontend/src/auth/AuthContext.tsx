/**
 * Authentication context: cookie-backed session bootstrap, login, registration,
 * profile updates, session refresh, and logout.
 */

import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { RegisterPayload } from "../api/client";
import { api, clearSession, onAuthCleared } from "../api/client";
import type { User } from "../api/types";

interface AuthState {
  user: User | null;
  /** True until the server cookie session has been checked once. */
  initializing: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (payload: RegisterPayload) => Promise<User>;
  updateProfile: (
    payload: Partial<Pick<User, "full_name" | "target_role" | "experience_level">>,
  ) => Promise<User>;
  refreshUser: () => Promise<User | null>;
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
      try {
        const me = await api.me();
        if (!cancelled) setUser(me);
      } catch {
        if (!cancelled) setUser(null);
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
    await api.login(email, password);
    try {
      const me = await api.me();
      setUser(me);
      return me;
    } catch (cause) {
      clearSession();
      throw cause;
    }
  }, []);

  const register = useCallback(async (payload: RegisterPayload) => {
    const created = await api.register(payload);
    // Log the freshly created user in so they land on their dashboard.
    await api.login(payload.email, payload.password);
    try {
      const me = await api.me();
      setUser(me);
      return created;
    } catch (cause) {
      clearSession();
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

  const refreshUser = useCallback(async () => {
    try {
      const me = await api.me();
      setUser(me);
      return me;
    } catch {
      return null;
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Best-effort server revocation; always clear local session state.
    } finally {
      clearSession();
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({ user, initializing, login, register, updateProfile, refreshUser, logout }),
    [user, initializing, login, register, updateProfile, refreshUser, logout],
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
