import { ChakraProvider } from "@chakra-ui/react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { mockTokens, mockUser, renderWithProviders } from "../test/helpers";
import { system } from "../theme";
import LoginPage from "./LoginPage";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("LoginPage", () => {
  it("renders labelled, focusable form controls and forgot-password link", () => {
    renderWithProviders(<LoginPage />, { route: "/login" });
    expect(screen.getByRole("heading", { level: 1, name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /forgot password\?/i })).toHaveAttribute(
      "href",
      "/forgot-password",
    );
  });

  it("validates email and required password client-side", async () => {
    const user = userEvent.setup();
    const loginSpy = vi.spyOn(api, "login");
    renderWithProviders(<LoginPage />, { route: "/login" });

    await user.type(screen.getByLabelText(/email address/i), "not-an-email");
    await user.click(screen.getByRole("button", { name: /sign in/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid email/i);
    expect(screen.getByLabelText(/email address/i)).toHaveAttribute("aria-invalid", "true");
    expect(loginSpy).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/email address/i));
    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    expect(screen.getByLabelText(/email address/i)).not.toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: /sign in/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/enter your password/i);
    expect(screen.getByLabelText(/password/i)).toHaveAttribute("aria-invalid", "true");
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("performs the login flow without writing localStorage", async () => {
    const user = userEvent.setup();
    const loginSpy = vi.spyOn(api, "login").mockResolvedValue(mockTokens);
    const meSpy = vi.spyOn(api, "me").mockResolvedValue(mockUser);

    renderWithProviders(<LoginPage />, { route: "/login" });

    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.type(screen.getByLabelText(/password/i), "super-secret-pass-123");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(loginSpy).toHaveBeenCalledWith("asha@example.com", "super-secret-pass-123");
    });
    await waitFor(() => {
      expect(meSpy).toHaveBeenCalled();
    });
    expect(localStorage.length).toBe(0);
  });

  it("rejects protocol-relative redirect targets and falls back safely", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "login").mockResolvedValue(mockTokens);
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    render(
      <ChakraProvider value={system}>
        <MemoryRouter initialEntries={[{ pathname: "/login", state: { from: "//evil.example" } }]}>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/assessment" element={<div>landed on assessment</div>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </ChakraProvider>,
    );

    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.type(screen.getByLabelText(/password/i), "super-secret-pass-123");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByText("landed on assessment")).toBeInTheDocument();
  });

  it("announces failures in an alert region and re-enables the form", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "login").mockRejectedValue(new Error("incorrect email or password"));

    renderWithProviders(<LoginPage />, { route: "/login" });

    await user.type(screen.getByLabelText(/email address/i), "asha@example.com");
    await user.type(screen.getByLabelText(/password/i), "wrong-password");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/incorrect email or password/i);
    expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();
  });
});
