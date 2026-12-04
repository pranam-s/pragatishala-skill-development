/**
 * Minimal typed HTTP and SSE client for the PragatiShala API.
 *
 * - Base URL defaults to a relative `/api/v1` (the Vite dev server proxies it
 *   to FastAPI — see `vite.config.ts`); override with `VITE_API_BASE_URL`.
 * - Sessions use HttpOnly cookies (`credentials: "include"`) paired with a
 *   double-submit CSRF header (`X-CSRF-Token`) read from `pragatishala_csrf`.
 * - On a 401 the client shares a single in-flight refresh promise before
 *   retrying so parallel 401s do not race rotated refresh tokens.
 */

import type {
  Assessment,
  CsrfTokenResponse,
  LearningPath,
  MarketInsightsRead,
  MessageResponse,
  PlatformEvent,
  Resume,
  ResumeGeneratePayload,
  ResumeUpdatePayload,
  TokenPair,
  User,
} from "./types";

const rawBaseUrl: string = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
export const API_BASE_URL: string = rawBaseUrl.replace(/\/+$/, "");

const CSRF_COOKIE_NAME = "pragatishala_csrf";
const CSRF_HEADER_NAME = "X-CSRF-Token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function getCookie(name: string): string | null {
  if (typeof document === "undefined" || !document.cookie) return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const raw = trimmed.slice(prefix.length);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

type AuthClearedListener = () => void;
const authClearedListeners = new Set<AuthClearedListener>();

export function onAuthCleared(listener: AuthClearedListener): () => void {
  authClearedListeners.add(listener);
  return () => {
    authClearedListeners.delete(listener);
  };
}

export function clearSession(): void {
  for (const listener of authClearedListeners) {
    listener();
  }
}

function buildHeaders(
  extra: HeadersInit | undefined,
  method: string,
  defaultContentType: string | null = "application/json",
): Headers {
  const headers = new Headers(extra);
  if (defaultContentType && !headers.has("Content-Type")) {
    headers.set("Content-Type", defaultContentType);
  }
  if (MUTATING_METHODS.has(method.toUpperCase())) {
    const csrf = getCookie(CSRF_COOKIE_NAME);
    if (csrf && !headers.has(CSRF_HEADER_NAME)) {
      headers.set(CSRF_HEADER_NAME, csrf);
    }
  }
  return headers;
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown };
    const detail = body.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const first = detail[0] as { loc?: unknown[]; msg?: string } | undefined;
      if (first?.msg) {
        const locParts = Array.isArray(first.loc)
          ? first.loc.filter(
              (part) =>
                part !== "body" &&
                part !== "query" &&
                part !== "path" &&
                (typeof part === "string" || typeof part === "number"),
            )
          : [];
        return locParts.length > 0 ? `${locParts.join(".")}: ${first.msg}` : first.msg;
      }
    }
  } catch {
    // fall through to generic message
  }
  return `Request failed with status ${response.status}`;
}

type RefreshOutcome = "ok" | "transient" | "unauthorized";

let refreshInFlight: Promise<RefreshOutcome> | null = null;
let csrfInFlight: Promise<string | null> | null = null;

async function fetchCsrfToken(): Promise<string | null> {
  if (csrfInFlight) {
    return csrfInFlight;
  }
  csrfInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/auth/csrf`, {
        method: "GET",
        credentials: "include",
      });
      if (!response.ok) return null;
      const data = (await response.json()) as Partial<CsrfTokenResponse>;
      return typeof data.csrf_token === "string" && data.csrf_token ? data.csrf_token : null;
    } catch {
      return null;
    } finally {
      csrfInFlight = null;
    }
  })();
  return csrfInFlight;
}

async function isCsrfError(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  try {
    const body = (await response.clone().json()) as { detail?: unknown };
    return body.detail === "missing or invalid CSRF token";
  } catch {
    return false;
  }
}

async function performRefresh(
  allowCsrfRetry = true,
  overrideCsrf?: string,
): Promise<RefreshOutcome> {
  try {
    const extraHeaders = overrideCsrf ? { [CSRF_HEADER_NAME]: overrideCsrf } : undefined;
    const headers = buildHeaders(extraHeaders, "POST", "application/json");
    const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      if (allowCsrfRetry && (await isCsrfError(response))) {
        const csrf = await fetchCsrfToken();
        if (csrf) {
          return performRefresh(false, csrf);
        }
      }
      if (response.status < 500 && response.status !== 429) {
        clearSession();
        return "unauthorized";
      }
      return "transient";
    }
    return "ok";
  } catch {
    return "transient";
  }
}

function tryRefresh(): Promise<RefreshOutcome> {
  if (refreshInFlight) {
    return refreshInFlight;
  }
  refreshInFlight = performRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit,
  allowRefresh: boolean,
  allowCsrfRetry = true,
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = buildHeaders(init.headers, method);
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    method,
    credentials: "include",
    headers,
  });

  if (response.status === 401 && allowRefresh) {
    const outcome = await tryRefresh();
    if (outcome === "ok") return request<T>(path, init, false, allowCsrfRetry);
  }
  if (MUTATING_METHODS.has(method) && allowCsrfRetry && (await isCsrfError(response))) {
    const csrf = await fetchCsrfToken();
    if (csrf) {
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set(CSRF_HEADER_NAME, csrf);
      return request<T>(path, { ...init, headers: retryHeaders }, allowRefresh, false);
    }
  }
  if (!response.ok) {
    throw new ApiError(response.status, await readError(response));
  }
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  const raw = await response.text();
  if (!raw) {
    return undefined as T;
  }
  return JSON.parse(raw) as T;
}

export interface RegisterPayload {
  email: string;
  password: string;
  full_name?: string;
  target_role?: string | null;
  experience_level?: string | null;
}

export interface SubscribeEventsOptions {
  onEvent: (event: PlatformEvent) => void;
  onOpen?: () => void;
  onError?: (error: unknown) => void;
  signal?: AbortSignal;
}

function parseSseFrame(frame: string): PlatformEvent | null {
  const lines = frame.split(/\r?\n/);
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  try {
    return JSON.parse(dataLines.join("\n")) as PlatformEvent;
  } catch {
    return null;
  }
}

export const api = {
  csrf(): Promise<CsrfTokenResponse> {
    return request<CsrfTokenResponse>("/auth/csrf", { method: "GET" }, false);
  },

  register(payload: RegisterPayload): Promise<User> {
    return request<User>(
      "/auth/register",
      { method: "POST", body: JSON.stringify(payload) },
      false,
    );
  },

  /** OAuth2 password flow: the backend expects form-encoded credentials. */
  login(email: string, password: string): Promise<TokenPair> {
    const form = new URLSearchParams({ username: email, password });
    return request<TokenPair>(
      "/auth/login",
      {
        method: "POST",
        body: form.toString(),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      },
      false,
    );
  },

  logout(): Promise<void> {
    return request<void>("/auth/logout", { method: "POST", body: JSON.stringify({}) }, false);
  },

  me(): Promise<User> {
    return request<User>("/auth/me", { method: "GET" }, true);
  },

  requestEmailVerification(email?: string): Promise<MessageResponse> {
    return request<MessageResponse>(
      "/auth/verify-email/request",
      {
        method: "POST",
        body: JSON.stringify(email ? { email } : {}),
      },
      !email,
    );
  },

  verifyEmail(token: string): Promise<MessageResponse> {
    return request<MessageResponse>(
      "/auth/verify-email",
      { method: "POST", body: JSON.stringify({ token }) },
      false,
    );
  },

  forgotPassword(email: string): Promise<MessageResponse> {
    return request<MessageResponse>(
      "/auth/forgot-password",
      { method: "POST", body: JSON.stringify({ email }) },
      false,
    );
  },

  resetPassword(token: string, newPassword: string): Promise<MessageResponse> {
    return request<MessageResponse>(
      "/auth/reset-password",
      { method: "POST", body: JSON.stringify({ token, new_password: newPassword }) },
      false,
    );
  },

  updateProfile(
    payload: Partial<Pick<User, "full_name" | "target_role" | "experience_level">>,
  ): Promise<User> {
    return request<User>("/users/me", { method: "PATCH", body: JSON.stringify(payload) }, true);
  },

  runAssessment(inputText: string, targetRole: string | null): Promise<Assessment> {
    return request<Assessment>(
      "/assessments",
      { method: "POST", body: JSON.stringify({ input_text: inputText, target_role: targetRole }) },
      true,
    );
  },

  listAssessments(): Promise<Assessment[]> {
    return request<Assessment[]>("/assessments", { method: "GET" }, true);
  },

  generateLearningPath(
    assessmentId: number | null,
    targetRole?: string | null,
  ): Promise<LearningPath> {
    const payload: { assessment_id?: number; target_role?: string } = {};
    if (assessmentId !== null) {
      payload.assessment_id = assessmentId;
    }
    if (targetRole?.trim()) {
      payload.target_role = targetRole.trim();
    }
    return request<LearningPath>(
      "/learning-paths/generate",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      true,
    );
  },

  listLearningPaths(): Promise<LearningPath[]> {
    return request<LearningPath[]>("/learning-paths", { method: "GET" }, true);
  },

  generateResume(payload: ResumeGeneratePayload): Promise<Resume> {
    return request<Resume>(
      "/resumes/generate",
      { method: "POST", body: JSON.stringify(payload) },
      true,
    );
  },

  listResumes(): Promise<Resume[]> {
    return request<Resume[]>("/resumes", { method: "GET" }, true);
  },

  updateResume(id: number, payload: ResumeUpdatePayload): Promise<Resume> {
    return request<Resume>(
      `/resumes/${id}`,
      { method: "PATCH", body: JSON.stringify(payload) },
      true,
    );
  },

  getMarketInsights(role: string, refresh = false): Promise<MarketInsightsRead> {
    const params = new URLSearchParams({ role: role.trim() });
    if (refresh) {
      params.set("refresh", "true");
    }
    return request<MarketInsightsRead>(
      `/market/insights?${params.toString()}`,
      { method: "GET" },
      true,
    );
  },

  async subscribeEvents({
    onEvent,
    onOpen,
    onError,
    signal,
  }: SubscribeEventsOptions): Promise<void> {
    const connect = async (allowRefresh: boolean): Promise<Response> => {
      const headers = buildHeaders({ Accept: "text/event-stream" }, "GET", null);
      const response = await fetch(`${API_BASE_URL}/events`, {
        method: "GET",
        credentials: "include",
        headers,
        signal,
      });
      if (response.status === 401 && allowRefresh) {
        await response.body?.cancel().catch(() => undefined);
        const outcome = await tryRefresh();
        if (outcome === "ok") return connect(false);
        if (outcome === "transient") {
          throw new Error("Temporary session refresh failure");
        }
      }
      return response;
    };

    try {
      const response = await connect(true);
      if (!response.ok) {
        throw new ApiError(response.status, await readError(response));
      }
      if (!response.body) {
        return;
      }
      onOpen?.();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!signal?.aborted) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) {
              for (const frame of buffer.split(/\r?\n\r?\n/)) {
                const parsed = parseSseFrame(frame);
                if (parsed) onEvent(parsed);
              }
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? "";
          for (const frame of parts) {
            const parsed = parseSseFrame(frame);
            if (parsed) {
              onEvent(parsed);
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      onError?.(error);
    }
  },
};
