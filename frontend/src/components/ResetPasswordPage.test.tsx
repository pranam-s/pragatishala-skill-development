import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { renderWithProviders } from "../test/helpers";
import ResetPasswordPage from "./ResetPasswordPage";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ResetPasswordPage", () => {
  it("pre-fills token from URL search params and validates inputs", async () => {
    const user = userEvent.setup();
    const resetSpy = vi.spyOn(api, "resetPassword");
    renderWithProviders(<ResetPasswordPage />, { route: "/reset-password?token=tok-from-url" });

    expect(
      screen.getByRole("heading", { level: 1, name: /choose a new password/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/reset token/i)).toHaveValue("tok-from-url");
    expect(screen.getByLabelText(/new password/i)).toHaveAttribute("autocomplete", "new-password");

    await user.type(screen.getByLabelText(/new password/i), "short");
    await user.click(screen.getByRole("button", { name: /reset password/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 8 characters/i);
    expect(resetSpy).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/reset token/i));
    await user.click(screen.getByRole("button", { name: /reset password/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/reset token/i);
    expect(resetSpy).not.toHaveBeenCalled();
  });

  it("submits token and new password and displays confirmation", async () => {
    const user = userEvent.setup();
    const resetSpy = vi.spyOn(api, "resetPassword").mockResolvedValue({
      message: "Password has been reset. Please sign in with your new password.",
    });
    renderWithProviders(<ResetPasswordPage />, { route: "/reset-password?token=tok-123" });

    await user.type(screen.getByLabelText(/new password/i), "new-strong-password-123");
    await user.click(screen.getByRole("button", { name: /reset password/i }));

    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledWith("tok-123", "new-strong-password-123");
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/password has been reset/i);
    expect(screen.getByLabelText(/new password/i)).toHaveValue("");
  });

  it("renders backend errors in alert region", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "resetPassword").mockRejectedValue(new Error("invalid or expired token"));
    renderWithProviders(<ResetPasswordPage />, { route: "/reset-password" });

    await user.type(screen.getByLabelText(/reset token/i), "bad-token");
    await user.type(screen.getByLabelText(/new password/i), "new-strong-password-123");
    await user.click(screen.getByRole("button", { name: /reset password/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid or expired token/i);
  });
});
