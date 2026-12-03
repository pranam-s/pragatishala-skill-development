import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { mockUser, renderWithProviders } from "../test/helpers";
import Navbar from "./Navbar";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Navbar", () => {
  it("renders signed-out navigation links without using a heading for the brand", () => {
    renderWithProviders(<Navbar />, { route: "/login" });

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    const signIn = screen.getByRole("link", { name: /^sign in$/i });
    expect(signIn).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /^register$/i })).not.toHaveAttribute("aria-current");
  });

  it("renders all feature links and logs out cleanly when signed in", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const logoutSpy = vi.spyOn(api, "logout").mockResolvedValue(undefined);

    renderWithProviders(<Navbar />, { route: "/resumes", withUser: true });

    const resumesLink = await screen.findByRole("link", { name: /^resumes$/i });
    expect(resumesLink).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /^assessment$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^learning path$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^market$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^profile$/i })).toBeInTheDocument();
    expect(screen.getByText(/signed in as asha@example\.com/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /log out/i }));
    expect(logoutSpy).toHaveBeenCalledWith("refresh-token");
  });
});
