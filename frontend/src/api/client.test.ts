import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL, ApiError, api, clearSession, getCookie, onAuthCleared } from "../api/client";
import type { PlatformEvent } from "../api/types";

const jsonBody = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );

const mockUserBody = {
  id: 1,
  email: "x@y.com",
  full_name: "",
  email_verified: false,
  target_role: null,
  experience_level: null,
  created_at: "2026-09-10T12:00:00Z",
};

function mockCsrfCookie(value: string) {
  vi.spyOn(document, "cookie", "get").mockReturnValue(
    `pragatishala_csrf=${encodeURIComponent(value)}`,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("api client", () => {
  it("normalizes API_BASE_URL without trailing slashes", () => {
    expect(API_BASE_URL.endsWith("/")).toBe(false);
  });

  it("reads cookies safely via getCookie", () => {
    expect(getCookie("pragatishala_csrf")).toBeNull();
    mockCsrfCookie("csrf-abc-123");
    expect(getCookie("pragatishala_csrf")).toBe("csrf-abc-123");
    expect(getCookie("missing")).toBeNull();
  });

  it("sends login credentials as an OAuth2 form with credentials: include and never writes localStorage", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        jsonBody({ token_type: "bearer", access_token: "a", refresh_token: "r", expires_in: 60 }),
      );

    const tokens = await api.login("me@example.com", "pw");

    expect(tokens.access_token).toBe("a");
    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    expect(String(init?.body)).toContain("username=me%40example.com");
    expect(new Headers(init?.headers).get("Content-Type")).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(localStorage.length).toBe(0);
  });

  it("uses credentials: include on GET without Authorization or CSRF headers", async () => {
    mockCsrfCookie("csrf-tok");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => jsonBody(mockUserBody));

    await api.me();

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/auth/me");
    expect(init?.credentials).toBe("include");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBeNull();
    expect(headers.get("X-CSRF-Token")).toBeNull();
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("attaches X-CSRF-Token on mutating requests when cookie exists", async () => {
    mockCsrfCookie("csrf-secret-xyz");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => jsonBody({ ...mockUserBody, full_name: "New Name" }));

    await api.updateProfile({ full_name: "New Name" });

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/users/me");
    expect(init?.method).toBe("PATCH");
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf-secret-xyz");
  });

  it("handles 204 No Content and 205 Reset Content cleanly", async () => {
    mockCsrfCookie("csrf-1");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 205 }));

    await expect(api.logout()).resolves.toBeUndefined();
    await expect(api.logout()).resolves.toBeUndefined();

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/auth/logout");
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf-1");
  });

  it("refreshes once on a 401 via cookie+CSRF and deduplicates concurrent refreshes", async () => {
    mockCsrfCookie("csrf-refresh-tok");
    let refreshCalls = 0;
    let meCalls = 0;
    let listCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        refreshCalls += 1;
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                new Response(
                  JSON.stringify({
                    token_type: "bearer",
                    access_token: "fresh",
                    refresh_token: "ref-2",
                    expires_in: 60,
                  }),
                  { status: 200, headers: { "Content-Type": "application/json" } },
                ),
              ),
            10,
          ),
        );
      }
      if (url.endsWith("/auth/me")) {
        meCalls += 1;
        if (meCalls === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ detail: "expired" }), { status: 401 }),
          );
        }
        return jsonBody(mockUserBody);
      }
      listCalls += 1;
      if (listCalls === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ detail: "expired" }), { status: 401 }),
        );
      }
      return jsonBody([]);
    });

    const [me, resumes] = await Promise.all([api.me(), api.listResumes()]);

    expect(me.id).toBe(1);
    expect(resumes).toEqual([]);
    expect(refreshCalls).toBe(1);
    const refreshCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/auth/refresh"));
    expect(refreshCall?.[1]?.credentials).toBe("include");
    expect(refreshCall?.[1]?.body).toBe("{}");
    expect(new Headers(refreshCall?.[1]?.headers).get("X-CSRF-Token")).toBe("csrf-refresh-tok");
    expect(localStorage.length).toBe(0);
  });

  it("surfaces FastAPI string detail messages as ApiError", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      jsonBody({ detail: "an account with a@b.com already exists" }, 409),
    );

    await expect(api.register({ email: "a@b.com", password: "password123" })).rejects.toMatchObject(
      { name: "ApiError", status: 409 },
    );
  });

  it("includes field location context for 422 validation errors and falls back on non-JSON", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(() =>
        jsonBody(
          {
            detail: [
              { loc: ["body", "input_text"], msg: "String should have at least 20 characters" },
              { msg: "second" },
            ],
          },
          422,
        ),
      )
      .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }));

    await expect(api.runAssessment("short", null)).rejects.toThrow(
      /input_text: String should have at least 20 characters/,
    );
    await expect(api.me()).rejects.toThrow(/Request failed with status 502/);
  });

  it("calls recovery, verification, csrf, and domain endpoints cleanly", async () => {
    mockCsrfCookie("csrf-call");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => jsonBody({}));

    await api.csrf();
    await api.requestEmailVerification();
    await api.requestEmailVerification("a@b.com");
    await api.verifyEmail("tok-v");
    await api.forgotPassword("a@b.com");
    await api.resetPassword("tok-r", "new-password-123");
    await api.listAssessments();
    await api.listLearningPaths();
    await api.generateLearningPath(0, "Backend Developer");
    await api.generateResume({ target_role: "Data Analyst", skills: ["SQL"] });
    await api.updateResume(2, { title: "Updated" });
    await api.getMarketInsights("Data Analyst", true);

    const urls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(urls).toEqual([
      "/api/v1/auth/csrf",
      "/api/v1/auth/verify-email/request",
      "/api/v1/auth/verify-email/request",
      "/api/v1/auth/verify-email",
      "/api/v1/auth/forgot-password",
      "/api/v1/auth/reset-password",
      "/api/v1/assessments",
      "/api/v1/learning-paths",
      "/api/v1/learning-paths/generate",
      "/api/v1/resumes/generate",
      "/api/v1/resumes/2",
      "/api/v1/market/insights?role=Data+Analyst&refresh=true",
    ]);
  });

  it("streams and parses SSE events with cookie credentials", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(": connected\n\n"));
        controller.enqueue(
          encoder.encode(
            'id: 1\nevent: assessment.completed\ndata: {"type":"assessment.completed","message":"Skill assessment #4 completed","payload":{"assessment_id":4}}\n\n',
          ),
        );
        controller.close();
      },
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );

    const events: PlatformEvent[] = [];
    const onOpen = vi.fn();
    const onError = vi.fn();
    await api.subscribeEvents({
      onOpen,
      onEvent: (event) => events.push(event),
      onError,
    });

    expect(fetchSpy.mock.calls[0]?.[1]?.credentials).toBe("include");
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        type: "assessment.completed",
        message: "Skill assessment #4 completed",
        payload: { assessment_id: 4 },
      },
    ]);
  });

  it("parses CRLF SSE framing, refreshes on 401 with X-CSRF-Token, and suppresses abort errors", async () => {
    mockCsrfCookie("csrf-sse-tok");
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"type":"resume.completed","message":"Resume #2 drafted","payload":{"resume_id":2}}\r\n\r\n',
          ),
        );
        controller.close();
      },
    });
    let eventsCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({
          token_type: "bearer",
          access_token: "fresh-sse",
          refresh_token: "ref-sse-2",
          expires_in: 60,
        });
      }
      eventsCalls += 1;
      if (eventsCalls === 1) {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );
    });

    const events: PlatformEvent[] = [];
    const onError = vi.fn();
    await api.subscribeEvents({ onEvent: (e) => events.push(e), onError });

    const refreshCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/auth/refresh"));
    expect(refreshCall?.[1]?.credentials).toBe("include");
    expect(new Headers(refreshCall?.[1]?.headers).get("X-CSRF-Token")).toBe("csrf-sse-tok");
    expect(events).toEqual([
      {
        type: "resume.completed",
        message: "Resume #2 drafted",
        payload: { resume_id: 2 },
      },
    ]);
    expect(onError).not.toHaveBeenCalled();

    const controller = new AbortController();
    controller.abort();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("Aborted", "AbortError"));
    await api.subscribeEvents({ onEvent: vi.fn(), onError, signal: controller.signal });
    expect(onError).not.toHaveBeenCalled();
  });

  it("notifies onAuthCleared listeners on clearSession", () => {
    const listener = vi.fn();
    const unsubscribe = onAuthCleared(listener);

    clearSession();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(new ApiError(400, "x").status).toBe(400);

    unsubscribe();
    clearSession();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("api client error paths", () => {
  it("clears session when refresh returns terminal 401 without looping", async () => {
    const cleared = vi.fn();
    const unsub = onAuthCleared(cleared);
    let meCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "invalid or expired refresh token" }, 401);
      }
      meCalls += 1;
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(meCalls).toBe(1);
    expect(cleared).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("does not invoke clearSession when refresh fails transiently (network error, 429, or 500)", async () => {
    const cleared = vi.fn();
    const unsub = onAuthCleared(cleared);

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return Promise.reject(new TypeError("network down"));
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(cleared).not.toHaveBeenCalled();

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "too many requests" }, 429);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(cleared).not.toHaveBeenCalled();

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "server error" }, 500);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(cleared).not.toHaveBeenCalled();
    unsub();
  });

  it("distinguishes transient SSE refresh failures from hard 401 in subscribeEvents", async () => {
    const cleared = vi.fn();
    const unsub = onAuthCleared(cleared);
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "too many requests" }, 429);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    const onError = vi.fn();
    await api.subscribeEvents({ onEvent: vi.fn(), onError });

    expect(onError).toHaveBeenCalledTimes(1);
    const err = onError.mock.calls[0][0];
    expect(err instanceof ApiError && err.status === 401).toBe(false);
    expect(cleared).not.toHaveBeenCalled();

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "invalid refresh" }, 401);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    const onHardError = vi.fn();
    await api.subscribeEvents({ onEvent: vi.fn(), onError: onHardError });
    expect(onHardError).toHaveBeenCalledTimes(1);
    expect(onHardError.mock.calls[0][0]).toMatchObject({ name: "ApiError", status: 401 });
    expect(cleared).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("recovers missing CSRF token via /auth/csrf for mutations and refresh, without retrying non-CSRF 403s", async () => {
    let patchCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/csrf")) {
        return jsonBody({ csrf_token: "recovered-csrf-1" });
      }
      if (url.endsWith("/users/me")) {
        patchCalls += 1;
        if (patchCalls === 1) {
          return jsonBody({ detail: "missing or invalid CSRF token" }, 403);
        }
        return jsonBody({ ...mockUserBody, full_name: "Recovered" });
      }
      return jsonBody({ detail: "unexpected" }, 500);
    });

    const updated = await api.updateProfile({ full_name: "Recovered" });
    expect(updated.full_name).toBe("Recovered");
    expect(patchCalls).toBe(2);
    const secondPatch = fetchSpy.mock.calls[2];
    expect(new Headers(secondPatch?.[1]?.headers).get("X-CSRF-Token")).toBe("recovered-csrf-1");

    // Refresh also recovers when CSRF cookie is missing.
    let refreshCalls = 0;
    let meCalls = 0;
    const refreshSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/csrf")) {
        return jsonBody({ csrf_token: "recovered-csrf-2" });
      }
      if (url.endsWith("/auth/refresh")) {
        refreshCalls += 1;
        if (refreshCalls === 1) {
          return jsonBody({ detail: "missing or invalid CSRF token" }, 403);
        }
        return jsonBody({
          token_type: "bearer",
          access_token: "a",
          refresh_token: "r",
          expires_in: 60,
        });
      }
      meCalls += 1;
      return meCalls === 1 ? jsonBody({ detail: "expired" }, 401) : jsonBody(mockUserBody);
    });

    await expect(api.me()).resolves.toMatchObject({ id: 1 });
    expect(refreshCalls).toBe(2);
    const secondRefresh = refreshSpy.mock.calls.filter(([u]) =>
      String(u).endsWith("/auth/refresh"),
    )[1];
    expect(new Headers(secondRefresh?.[1]?.headers).get("X-CSRF-Token")).toBe("recovered-csrf-2");

    // Non-CSRF 403 (such as unverified login) must not trigger /auth/csrf.
    const loginSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => jsonBody({ detail: "email address is not verified" }, 403));
    loginSpy.mockClear();
    await expect(api.login("u@example.com", "secret-pass")).rejects.toMatchObject({
      status: 403,
      message: "email address is not verified",
    });
    expect(loginSpy).toHaveBeenCalledTimes(1);
  });
});
