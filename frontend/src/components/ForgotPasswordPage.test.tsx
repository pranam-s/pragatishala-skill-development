import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { renderWithProviders } from "../test/helpers";
import ForgotPasswordPage from "./ForgotPasswordPage";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ForgotPasswordPage", () => {
  it("renders labelled email input, submit button, and persistent status region", () => {
    renderWithProviders(<ForgotPasswordPage />, { route: "/forgot-password" });
    expect(
      screen.getByRole("heading", { level: 1, name: /reset your password/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/email address/i)).toHaveAttribute("autocomplete", "email");
    expect(screen.getByRole("button", { name: /send reset link/i })).toBeInTheDocument();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("validates email format client-side before calling the API", async () => {
    const user = userEvent.setup();
    const forgotSpy = vi.spyOn(api, "forgotPassword");
    renderWithProviders(<ForgotPasswordPage />, { route: "/forgot-password" });

    await user.type(screen.getByLabelText(/email address/i), "bad-email");
    await user.click(screen.getByRole("button", { name: /send reset link/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/valid email/i);
    expect(screen.getByLabelText(/email address/i)).toHaveAttribute("aria-invalid", "true");
    expect(forgotSpy).not.toHaveBeenCalled();
  });

  it("submits email and displays uniform confirmation in status region", async () => {
    const user = userEvent.setup();
    const forgotSpy = vi.spyOn(api, "forgotPassword").mockResolvedValue({
      message: "If an account matches that email, a password reset link has been sent.",
    });
    renderWithProviders(<ForgotPasswordPage />, { route: "/forgot-password" });

    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.click(screen.getByRole("button", { name: /send reset link/i }));

    await waitFor(() => {
      expect(forgotSpy).toHaveBeenCalledWith("asha@example.com");
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      /password reset link has been sent/i,
    );
  });

  it("announces API errors in alert region", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "forgotPassword").mockRejectedValue(new Error("Too many requests"));
    renderWithProviders(<ForgotPasswordPage />, { route: "/forgot-password" });

    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.click(screen.getByRole("button", { name: /send reset link/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/too many requests/i);
  });
});
