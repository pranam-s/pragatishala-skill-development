import { ChakraProvider } from "@chakra-ui/react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, clearSession } from "../api/client";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import ProtectedRoute from "../components/ProtectedRoute";
import { mockTokens, mockUser } from "../test/helpers";
import { system } from "../theme";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function LogoutProbe() {
  const { user, logout, login, register, refreshUser } = useAuth();
  return (
    <div>
      <span>
        {user ? `user:${user.email}:verified=${String(user.email_verified)}` : "anonymous"}
      </span>
      <button type="button" onClick={() => void logout()}>
        Log out
      </button>
      <button type="button" onClick={() => void refreshUser()}>
        Refresh user
      </button>
      <button
        type="button"
        onClick={() => {
          void login("asha@example.com", "password123").catch(() => undefined);
        }}
      >
        Trigger login
      </button>
      <button
        type="button"
        onClick={() => {
          void register({ email: "asha@example.com", password: "password123" }).catch(
            () => undefined,
          );
        }}
      >
        Trigger register
      </button>
    </div>
  );
}

function LoginStateProbe() {
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "none";
  return <div>login page from:{from}</div>;
}

function Orphan() {
  useAuth();
  return null;
}

describe("AuthContext", () => {
  it("starts anonymous when api.me() returns 401", async () => {
    const meSpy = vi.spyOn(api, "me").mockRejectedValue(new ApiError(401, "unauthorized"));
    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });
    expect(meSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(0);
  });

  it("restores the session from server cookies via api.me() on mount", async () => {
    const meSpy = vi.spyOn(api, "me").mockResolvedValue(mockUser);

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(`user:${mockUser.email}:verified=false`)).toBeInTheDocument();
    });
    expect(meSpy).toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("refreshes the current user state via refreshUser()", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me")
      .mockResolvedValueOnce(mockUser)
      .mockResolvedValueOnce({ ...mockUser, email_verified: true });

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText(`user:${mockUser.email}:verified=false`);

    await user.click(screen.getByRole("button", { name: /refresh user/i }));
    await waitFor(() => {
      expect(screen.getByText(`user:${mockUser.email}:verified=true`)).toBeInTheDocument();
    });
  });

  it("revokes via api.logout and clears the session on logout", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const logoutSpy = vi.spyOn(api, "logout").mockResolvedValue(undefined);

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText(`user:${mockUser.email}:verified=false`);

    await user.click(screen.getByRole("button", { name: /log out/i }));

    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    expect(logoutSpy).toHaveBeenCalledWith();
    expect(localStorage.length).toBe(0);
  });

  it("clears local session state even when api.logout rejects", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "logout").mockRejectedValue(new Error("network error"));

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText(`user:${mockUser.email}:verified=false`);

    await user.click(screen.getByRole("button", { name: /log out/i }));

    expect(await screen.findByText("anonymous")).toBeInTheDocument();
  });

  it("remains anonymous if api.me() fails inside login or register", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "login").mockResolvedValue(mockTokens);
    vi.spyOn(api, "register").mockResolvedValue(mockUser);
    vi.spyOn(api, "me").mockRejectedValue(new ApiError(500, "profile lookup failed"));

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText("anonymous");

    await user.click(screen.getByRole("button", { name: /trigger login/i }));
    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /trigger register/i }));
    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });
  });
});

describe("ProtectedRoute", () => {
  function renderAtRoute(route: string, element: React.ReactNode) {
    return render(
      <ChakraProvider value={system}>
        <AuthProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route path="/login" element={<LoginStateProbe />} />
              <Route path="/resumes" element={element} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ChakraProvider>,
    );
  }

  it("redirects anonymous visitors to /login with state.from", async () => {
    vi.spyOn(api, "me").mockRejectedValue(new ApiError(401, "unauthorized"));
    renderAtRoute(
      "/resumes",
      <ProtectedRoute>
        <div>secret</div>
      </ProtectedRoute>,
    );

    expect(await screen.findByText("login page from:/resumes")).toBeInTheDocument();
    expect(screen.queryByText("secret")).not.toBeInTheDocument();
  });

  it("renders children for signed-in users and redirects immediately when clearSession runs mid-session", async () => {
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    renderAtRoute(
      "/resumes",
      <ProtectedRoute>
        <div>resumes content</div>
      </ProtectedRoute>,
    );

    expect(await screen.findByText("resumes content")).toBeInTheDocument();

    act(() => {
      clearSession();
    });
    expect(await screen.findByText("login page from:/resumes")).toBeInTheDocument();
  });
});

describe("useAuth guard", () => {
  it("throws a helpful error when used outside AuthProvider", () => {
    expect(() => render(<Orphan />)).toThrow(/useAuth must be used inside/i);
  });
});
