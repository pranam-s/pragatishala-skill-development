import { ChakraProvider } from "@chakra-ui/react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, clearTokens } from "../api/client";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import ProtectedRoute from "../components/ProtectedRoute";
import { mockTokens, mockUser } from "../test/helpers";
import { system } from "../theme";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function LogoutProbe() {
  const { user, logout, login, register } = useAuth();
  return (
    <div>
      <span>{user ? `user:${user.email}` : "anonymous"}</span>
      <button type="button" onClick={() => void logout()}>
        Log out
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
  it("starts anonymous when no tokens are stored", async () => {
    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });
  });

  it("restores the session from a stored token on mount", async () => {
    localStorage.setItem("pragatishala.access_token", "stored");
    localStorage.setItem("pragatishala.refresh_token", "stored-refresh");
    const meSpy = vi.spyOn(api, "me").mockResolvedValue(mockUser);

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(`user:${mockUser.email}`)).toBeInTheDocument();
    });
    expect(meSpy).toHaveBeenCalled();
  });

  it("revokes via api.logout and clears the session on logout", async () => {
    const user = userEvent.setup();
    localStorage.setItem("pragatishala.access_token", "stored");
    localStorage.setItem("pragatishala.refresh_token", "stored-refresh");
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const logoutSpy = vi.spyOn(api, "logout").mockResolvedValue(undefined);

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText(`user:${mockUser.email}`);

    await user.click(screen.getByRole("button", { name: /log out/i }));

    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    expect(logoutSpy).toHaveBeenCalledWith("stored-refresh");
    expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
    expect(localStorage.getItem("pragatishala.refresh_token")).toBeNull();
  });

  it("drops stored tokens on 401/403 auth failure", async () => {
    localStorage.setItem("pragatishala.access_token", "bad");
    localStorage.setItem("pragatishala.refresh_token", "bad");
    vi.spyOn(api, "me").mockRejectedValue(new ApiError(403, "forbidden"));

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });
    expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
  });

  it("clears local session state even when api.logout rejects", async () => {
    const user = userEvent.setup();
    localStorage.setItem("pragatishala.access_token", "stored");
    localStorage.setItem("pragatishala.refresh_token", "stored-refresh");
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "logout").mockRejectedValue(new Error("network error"));

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );
    await screen.findByText(`user:${mockUser.email}`);

    await user.click(screen.getByRole("button", { name: /log out/i }));

    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
  });

  it("preserves stored tokens on transient network or 5xx errors", async () => {
    localStorage.setItem("pragatishala.access_token", "still-valid");
    localStorage.setItem("pragatishala.refresh_token", "still-valid-refresh");
    vi.spyOn(api, "me").mockRejectedValue(new ApiError(503, "temporarily unavailable"));

    render(
      <AuthProvider>
        <LogoutProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("anonymous")).toBeInTheDocument();
    });
    expect(localStorage.getItem("pragatishala.access_token")).toBe("still-valid");
    expect(localStorage.getItem("pragatishala.refresh_token")).toBe("still-valid-refresh");
  });

  it("rolls back tokens if api.me() fails inside login or register", async () => {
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
      expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: /trigger register/i }));
    await waitFor(() => {
      expect(localStorage.getItem("pragatishala.access_token")).toBeNull();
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
    renderAtRoute(
      "/resumes",
      <ProtectedRoute>
        <div>secret</div>
      </ProtectedRoute>,
    );

    expect(await screen.findByText("login page from:/resumes")).toBeInTheDocument();
    expect(screen.queryByText("secret")).not.toBeInTheDocument();
  });

  it("renders children for signed-in users and redirects immediately when clearTokens runs mid-session", async () => {
    localStorage.setItem("pragatishala.access_token", "a");
    localStorage.setItem("pragatishala.refresh_token", "r");
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    renderAtRoute(
      "/resumes",
      <ProtectedRoute>
        <div>resumes content</div>
      </ProtectedRoute>,
    );

    expect(await screen.findByText("resumes content")).toBeInTheDocument();

    act(() => {
      clearTokens();
    });
    expect(await screen.findByText("login page from:/resumes")).toBeInTheDocument();
  });
});

describe("useAuth guard", () => {
  it("throws a helpful error when used outside AuthProvider", () => {
    expect(() => render(<Orphan />)).toThrow(/useAuth must be used inside/i);
  });
});
