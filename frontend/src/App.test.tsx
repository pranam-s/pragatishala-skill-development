import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { ApiError, api } from "./api/client";
import { mockTokens, mockUser, renderWithProviders } from "./test/helpers";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("App", () => {
  it("renders a single h1 on HomePage, a skip link, and a non-heading brand mark", async () => {
    renderWithProviders(<App />, { route: "/" });

    const headings = await screen.findAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("PragatiShala");
    expect(screen.getByRole("link", { name: /skip to main content/i })).toHaveAttribute(
      "href",
      "#main-content",
    );
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });

  it("preserves state.from deep-link redirects through login without racing to /assessment", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "login").mockResolvedValue(mockTokens);
    vi.spyOn(api, "me")
      .mockRejectedValueOnce(new ApiError(401, "unauthorized"))
      .mockResolvedValue(mockUser);
    vi.spyOn(api, "subscribeEvents").mockResolvedValue(undefined);

    renderWithProviders(<App />, { route: "/market" });

    expect(await screen.findByRole("heading", { level: 1, name: /sign in/i })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.type(screen.getByLabelText(/password/i), "super-secret-pass-123");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(
      await screen.findByRole("heading", { level: 1, name: /market insights/i }),
    ).toBeInTheDocument();
  });

  it("preserves state.from across the login-to-register link", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "register").mockResolvedValue(mockUser);
    vi.spyOn(api, "login").mockResolvedValue(mockTokens);
    vi.spyOn(api, "me")
      .mockRejectedValueOnce(new ApiError(401, "unauthorized"))
      .mockResolvedValue(mockUser);
    vi.spyOn(api, "listResumes").mockResolvedValue([]);
    vi.spyOn(api, "subscribeEvents").mockResolvedValue(undefined);

    renderWithProviders(<App />, { route: "/resumes" });

    expect(await screen.findByRole("heading", { level: 1, name: /sign in/i })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: /create an account/i }));

    expect(
      await screen.findByRole("heading", { level: 1, name: /create your account/i }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.type(screen.getByLabelText(/^password/i), "super-secret-pass-123");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    expect(
      await screen.findByRole("heading", { level: 1, name: /resume builder/i }),
    ).toBeInTheDocument();
  });

  it("renders an accessible 404 page on unknown routes", async () => {
    renderWithProviders(<App />, { route: "/does-not-exist" });
    expect(
      await screen.findByRole("heading", { level: 1, name: /page not found/i }),
    ).toBeInTheDocument();
  });

  it("renders recovery and verification routes cleanly", async () => {
    const { unmount } = renderWithProviders(<App />, { route: "/forgot-password" });
    expect(
      await screen.findByRole("heading", { level: 1, name: /reset your password/i }),
    ).toBeInTheDocument();
    unmount();

    const resetView = renderWithProviders(<App />, { route: "/reset-password?token=abc" });
    expect(
      await screen.findByRole("heading", { level: 1, name: /choose a new password/i }),
    ).toBeInTheDocument();
    resetView.unmount();

    renderWithProviders(<App />, { route: "/verify-email" });
    expect(
      await screen.findByRole("heading", { level: 1, name: /verify your email/i }),
    ).toBeInTheDocument();
  });

  it("displays and dismisses live SSE platform events for signed-in users", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "listAssessments").mockResolvedValue([]);
    vi.spyOn(api, "subscribeEvents").mockImplementation(async ({ onEvent }) => {
      onEvent({
        type: "assessment.completed",
        message: "Skill assessment #9 completed",
        payload: { assessment_id: 9 },
      });
    });

    renderWithProviders(<App />, { route: "/assessment", withUser: true });

    await waitFor(() => {
      expect(screen.getByText(/Live activity: Skill assessment #9 completed/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByText(/Live activity:/i)).not.toBeInTheDocument();
  });

  it("shows a session-check spinner on /, /login, and /assessment while bootstrapping, then routes cleanly", async () => {
    const resolvers: Array<(value: typeof mockUser) => void> = [];
    vi.spyOn(api, "me").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.spyOn(api, "listAssessments").mockResolvedValue([]);
    vi.spyOn(api, "subscribeEvents").mockResolvedValue(undefined);

    const { unmount } = renderWithProviders(<App />, { route: "/", withUser: true });
    expect(screen.getByRole("status")).toHaveTextContent(/checking your session/i);
    expect(
      screen.queryByRole("link", { name: /create your free account/i }),
    ).not.toBeInTheDocument();

    await act(async () => {
      for (const resolve of resolvers.splice(0)) resolve(mockUser);
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: /skill assessment/i }),
    ).toBeInTheDocument();
    unmount();

    renderWithProviders(<App />, { route: "/login", withUser: true });
    expect(screen.getByRole("status")).toHaveTextContent(/checking your session/i);
    expect(screen.queryByRole("heading", { level: 1, name: /sign in/i })).not.toBeInTheDocument();

    await act(async () => {
      for (const resolve of resolvers.splice(0)) resolve(mockUser);
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: /skill assessment/i }),
    ).toBeInTheDocument();
  });

  it("moves focus to #main-content on client-side route transitions without stealing initial load focus", async () => {
    const user = userEvent.setup();
    renderWithProviders(<App />, { route: "/" });

    await screen.findByRole("heading", { level: 1, name: "PragatiShala" });
    const main = screen.getByRole("main");
    expect(main).not.toHaveFocus();

    await user.click(screen.getByRole("link", { name: /create your free account/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: /create your account/i }),
    ).toBeInTheDocument();
    expect(main).toHaveFocus();
  });
});
