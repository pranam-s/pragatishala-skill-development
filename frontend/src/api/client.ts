/**
 * Minimal typed HTTP and SSE client for the PragatiShala API.
 *
 * - Base URL defaults to a relative `/api/v1` (the Vite dev server proxies it
 *   to FastAPI — see `vite.config.ts`); override with `VITE_API_BASE_URL`.
 * - Access tokens are attached automatically; on a 401 the client shares a
 *   single in-flight refresh promise before retrying so parallel 401s do not
 *   race rotated refresh tokens.
 */

import type {
  Assessment,
  LearningPath,
  MarketInsightsRead,
  PlatformEvent,
  Resume,
  ResumeGeneratePayload,
  ResumeUpdatePayload,
  TokenPair,
  User,
} from "./types";

const rawBaseUrl: string = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
export const API_BASE_URL: string = rawBaseUrl.replace(/\/+$/, "");

const ACCESS_KEY = "pragatishala.access_token";
const REFRESH_KEY = "pragatishala.refresh_token";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

export function setTokens(tokens: Pick<TokenPair, "access_token" | "refresh_token">): void {
  localStorage.setItem(ACCESS_KEY, tokens.access_token);
  localStorage.setItem(REFRESH_KEY, tokens.refresh_token);
}

type AuthClearedListener = () => void;
const authClearedListeners = new Set<AuthClearedListener>();

export function onAuthCleared(listener: AuthClearedListener): () => void {
  authClearedListeners.add(listener);
  return () => {
    authClearedListeners.delete(listener);
  };
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  for (const listener of authClearedListeners) {
    listener();
  }
}

function buildHeaders(
  extra: HeadersInit | undefined,
  auth: boolean,
  defaultContentType: string | null = "application/json",
): Headers {
  const headers = new Headers(extra);
  if (defaultContentType && !headers.has("Content-Type")) {
    headers.set("Content-Type", defaultContentType);
  }
  if (auth) {
    const token = getAccessToken();
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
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

let refreshInFlight: Promise<boolean> | null = null;

async function performRefresh(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  try {
    const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: new Headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!response.ok) {
      if (response.status < 500 && response.status !== 429) {
        clearTokens();
      }
      return false;
    }
    setTokens((await response.json()) as TokenPair);
    return true;
  } catch {
    return false;
  }
}

function tryRefresh(): Promise<boolean> {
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
  init: RequestInit & { auth?: boolean },
  allowRefresh: boolean,
): Promise<T> {
  const headers = buildHeaders(init.headers, init.auth !== false);
  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });

  if (response.status === 401 && allowRefresh && getRefreshToken()) {
    const refreshed = await tryRefresh();
    if (refreshed) return request<T>(path, init, false);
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
  register(payload: RegisterPayload): Promise<User> {
    return request<User>(
      "/auth/register",
      { method: "POST", body: JSON.stringify(payload), auth: false },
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
        auth: false,
      },
      false,
    );
  },

  logout(refreshToken?: string | null): Promise<void> {
    return request<void>(
      "/auth/logout",
      {
        method: "POST",
        body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
      },
      false,
    );
  },

  me(): Promise<User> {
    return request<User>("/auth/me", { method: "GET" }, true);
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
      const headers = buildHeaders({ Accept: "text/event-stream" }, true, null);
      const response = await fetch(`${API_BASE_URL}/events`, { method: "GET", headers, signal });
      if (response.status === 401 && allowRefresh && getRefreshToken()) {
        await response.body?.cancel().catch(() => undefined);
        const refreshed = await tryRefresh();
        if (refreshed) return connect(false);
        // Preserve retryable status when refresh failed transiently (tokens still stored).
        if (getRefreshToken()) {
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
