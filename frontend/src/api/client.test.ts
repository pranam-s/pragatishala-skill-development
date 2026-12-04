import { afterEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL, ApiError, api, clearTokens, onAuthCleared, setTokens } from "../api/client";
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
  target_role: null,
  experience_level: null,
  created_at: "2026-09-10T12:00:00Z",
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("api client", () => {
  it("normalizes API_BASE_URL without trailing slashes", () => {
    expect(API_BASE_URL.endsWith("/")).toBe(false);
  });

  it("sends login credentials as an OAuth2 form", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        jsonBody({ token_type: "bearer", access_token: "a", refresh_token: "r", expires_in: 60 }),
      );

    const tokens = await api.login("me@example.com", "pw");

    expect(tokens.access_token).toBe("a");
    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(String(init?.body)).toContain("username=me%40example.com");
    expect(new Headers(init?.headers).get("Content-Type")).toBe(
      "application/x-www-form-urlencoded",
    );
  });

  it("attaches the bearer token to authenticated requests", async () => {
    setTokens({ access_token: "tok-1", refresh_token: "ref-1" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => jsonBody(mockUserBody));

    await api.me();

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/auth/me");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer tok-1");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("handles 204 No Content and 205 Reset Content cleanly", async () => {
    setTokens({ access_token: "tok-1", refresh_token: "ref-1" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 205 }));

    await expect(api.logout("ref-1")).resolves.toBeUndefined();
    await expect(api.logout("ref-1")).resolves.toBeUndefined();

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/auth/logout");
    expect(init?.method).toBe("POST");
    expect(String(init?.body)).toContain("ref-1");
  });

  it("refreshes once on a 401 and deduplicates concurrent refreshes", async () => {
    setTokens({ access_token: "expired", refresh_token: "ref-1" });
    let refreshCalls = 0;
    let meCalls = 0;
    let listCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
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
    expect(localStorage.getItem("pragatishala.access_token")).toBe("fresh");
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("ref-2");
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

  it("sends assessment_id: 0 when assessmentId is 0", async () => {
    setTokens({ access_token: "tok", refresh_token: "ref" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      jsonBody({
        id: 1,
        assessment_id: 0,
        target_role: null,
        engine_used: "rule_based",
        created_at: "2026-09-10T12:00:00Z",
        content: null,
      }),
    );

    await api.generateLearningPath(0, "Backend Developer");

    const [, init] = fetchSpy.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({
      assessment_id: 0,
      target_role: "Backend Developer",
    });
  });

  it("calls assessment, learning-path, resume, and market endpoints", async () => {
    setTokens({ access_token: "tok", refresh_token: "ref" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => jsonBody({}));

    await api.listAssessments();
    await api.listLearningPaths();
    await api.generateResume({ target_role: "Data Analyst", skills: ["SQL"] });
    await api.updateResume(2, { title: "Updated" });
    await api.getMarketInsights("Data Analyst", true);

    const urls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(urls).toEqual([
      "/api/v1/assessments",
      "/api/v1/learning-paths",
      "/api/v1/resumes/generate",
      "/api/v1/resumes/2",
      "/api/v1/market/insights?role=Data+Analyst&refresh=true",
    ]);
  });

  it("streams and parses SSE events with bearer auth", async () => {
    setTokens({ access_token: "tok-sse", refresh_token: "ref" });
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
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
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

  it("parses CRLF SSE framing, refreshes on 401, and suppresses abort errors", async () => {
    setTokens({ access_token: "expired-sse", refresh_token: "ref-sse" });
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
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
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

  it("notifies onAuthCleared listeners on clearTokens", () => {
    const listener = vi.fn();
    const unsubscribe = onAuthCleared(listener);

    setTokens({ access_token: "a", refresh_token: "r" });
    clearTokens();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
    expect(localStorage.getItem("pragatishala.refresh_token")).toBeNull();
    expect(new ApiError(400, "x").status).toBe(400);

    unsubscribe();
    clearTokens();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("api client error paths", () => {
  it("does not loop when the refresh request itself fails", async () => {
    setTokens({ access_token: "expired", refresh_token: "ref" });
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
    expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
  });

  it("keeps the original 401 when no refresh token exists", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      jsonBody({ detail: "not authenticated" }, 401),
    );

    await expect(api.me()).rejects.toThrow(/not authenticated/);
  });

  it("patches the profile with bearer auth", async () => {
    setTokens({ access_token: "tok", refresh_token: "ref" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => jsonBody({ ...mockUserBody, full_name: "New Name" }));

    const updated = await api.updateProfile({ full_name: "New Name" });

    expect(updated.full_name).toBe("New Name");
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("/api/v1/users/me");
    expect(init?.method).toBe("PATCH");
    expect(String(init?.body)).toContain("New Name");
  });

  it("keeps tokens when refresh fails transiently (network error, 429, or 500)", async () => {
    setTokens({ access_token: "expired", refresh_token: "ref" });
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return Promise.reject(new TypeError("network down"));
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    // A network blip must NOT destroy the stored session.
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("ref");

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "too many requests" }, 429);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("ref");

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonBody({ detail: "server error" }, 500);
      }
      return Promise.resolve(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }));
    });

    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("ref");
  });

  it("distinguishes transient SSE refresh failures from hard 401 in subscribeEvents", async () => {
    setTokens({ access_token: "expired", refresh_token: "ref" });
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
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("ref");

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
    expect(localStorage.getItem("pragatishala.refresh_token")).toBeNull();
  });
});
