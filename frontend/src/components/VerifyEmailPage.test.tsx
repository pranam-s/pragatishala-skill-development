import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { mockUser, renderWithProviders } from "../test/helpers";
import VerifyEmailPage from "./VerifyEmailPage";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("VerifyEmailPage", () => {
  it("automatically verifies a ?token= query parameter once and updates status", async () => {
    const verifySpy = vi.spyOn(api, "verifyEmail").mockResolvedValue({
      message: "Email address verified.",
    });
    const meSpy = vi.spyOn(api, "me").mockResolvedValue({ ...mockUser, email_verified: true });

    renderWithProviders(<VerifyEmailPage />, { route: "/verify-email?token=verify-tok-1" });

    await waitFor(() => {
      expect(verifySpy).toHaveBeenCalledWith("verify-tok-1");
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/email address verified/i);
    expect(meSpy).toHaveBeenCalled();
  });

  it("supports manual token verification and validation", async () => {
    const user = userEvent.setup();
    const verifySpy = vi.spyOn(api, "verifyEmail").mockResolvedValue({
      message: "Email address verified.",
    });
    renderWithProviders(<VerifyEmailPage />, { route: "/verify-email" });

    await user.click(screen.getByRole("button", { name: /^verify email$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/verification token/i);
    expect(verifySpy).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/verification token/i), "manual-tok-2");
    await user.click(screen.getByRole("button", { name: /^verify email$/i }));

    await waitFor(() => {
      expect(verifySpy).toHaveBeenCalledWith("manual-tok-2");
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/email address verified/i);
  });

  it("allows signed-out visitors to resend a verification email", async () => {
    const user = userEvent.setup();
    const resendSpy = vi.spyOn(api, "requestEmailVerification").mockResolvedValue({
      message: "If an unverified account matches that email, a verification link has been sent.",
    });
    renderWithProviders(<VerifyEmailPage />, { route: "/verify-email" });

    await user.click(screen.getByRole("button", { name: /resend verification email/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid email/i);
    expect(resendSpy).not.toHaveBeenCalled();

    await user.type(await screen.findByLabelText(/email address/i), "asha@example.com");
    await user.click(screen.getByRole("button", { name: /resend verification email/i }));

    await waitFor(() => {
      expect(resendSpy).toHaveBeenCalledWith("asha@example.com");
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/verification link has been sent/i);
  });

  it("allows signed-in users to resend without re-entering email and surfaces errors", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const resendSpy = vi
      .spyOn(api, "requestEmailVerification")
      .mockRejectedValue(new Error("Rate limited"));

    renderWithProviders(<VerifyEmailPage />, { route: "/verify-email", withUser: true });

    expect(
      await screen.findByText(/send a fresh verification link to asha@example.com/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /resend verification email/i }));

    await waitFor(() => {
      expect(resendSpy).toHaveBeenCalledWith(undefined);
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/rate limited/i);
  });
});
