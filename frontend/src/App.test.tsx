import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { api } from "./api/client";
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
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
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
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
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
});
