import { ChakraProvider } from "@chakra-ui/react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { User } from "../api/types";
import { AuthProvider } from "../auth/AuthContext";
import { mockUser } from "../test/helpers";
import { system } from "../theme";
import ProfilePage from "./ProfilePage";
import ProtectedRoute from "./ProtectedRoute";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function renderSignedIn(userOverride: User = mockUser) {
  vi.spyOn(api, "me").mockResolvedValue(userOverride);
  return render(
    <ChakraProvider value={system}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/profile"]}>
          <Routes>
            <Route path="/login" element={<div>login page</div>} />
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ChakraProvider>,
  );
}

describe("ProfilePage", () => {
  it("renders the form pre-filled from the signed-in profile", async () => {
    renderSignedIn();

    expect(await screen.findByLabelText(/email address/i)).toHaveValue(mockUser.email);
    expect(screen.getByRole("heading", { level: 1, name: /your profile/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/full name/i)).toHaveValue(mockUser.full_name);
    expect(screen.getByLabelText(/target role/i)).toHaveValue(mockUser.target_role);
    expect(screen.getByLabelText(/experience level/i)).toHaveValue(mockUser.experience_level);
    expect(screen.getByRole("button", { name: /save changes/i })).toBeInTheDocument();
    expect(screen.getByText(/member since/i)).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /resend verification email/i })).toBeInTheDocument();
  });

  it("shows Verified badge and hides resend controls when email is verified", async () => {
    renderSignedIn({ ...mockUser, email_verified: true });

    expect(await screen.findByLabelText(/email address/i)).toHaveValue(mockUser.email);
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /resend verification email/i }),
    ).not.toBeInTheDocument();
  });

  it("resends verification email and handles errors in the alert region", async () => {
    const user = userEvent.setup();
    const resendSpy = vi.spyOn(api, "requestEmailVerification").mockResolvedValue({
      message: "If an unverified account matches that email, a verification link has been sent.",
    });
    renderSignedIn();

    await user.click(await screen.findByRole("button", { name: /resend verification email/i }));
    await waitFor(() => {
      expect(resendSpy).toHaveBeenCalledWith();
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/verification link has been sent/i);

    resendSpy.mockRejectedValueOnce(new Error("Too many requests"));
    await user.click(screen.getByRole("button", { name: /resend verification email/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/too many requests/i);
  });

  it("omits member-since text when created_at is not a valid date", async () => {
    renderSignedIn({ ...mockUser, created_at: "not-a-date" });

    expect(await screen.findByLabelText(/email address/i)).toHaveValue(mockUser.email);
    expect(screen.queryByText(/invalid date/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/member since/i)).not.toBeInTheDocument();
  });

  it("saves changes and confirms with a status message", async () => {
    const user = userEvent.setup();
    const updateSpy = vi
      .spyOn(api, "updateProfile")
      .mockResolvedValue({ ...mockUser, full_name: "Asha V.", target_role: "Analytics Engineer" });
    renderSignedIn();

    const name = await screen.findByLabelText(/full name/i);
    await user.clear(name);
    await user.type(name, "Asha V.");
    await user.clear(screen.getByLabelText(/target role/i));
    await user.type(screen.getByLabelText(/target role/i), "Analytics Engineer");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({
        full_name: "Asha V.",
        target_role: "Analytics Engineer",
        experience_level: mockUser.experience_level,
      });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/profile saved/i);

    await user.type(name, " Updated");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("announces backend errors without losing edits", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "updateProfile").mockRejectedValue(new Error("Could not validate credentials"));
    renderSignedIn();

    const name = await screen.findByLabelText(/full name/i);
    await user.clear(name);
    await user.type(name, "Edited Name");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not validate credentials/i);
    expect(screen.getByLabelText(/full name/i)).toHaveValue("Edited Name");
  });

  it("logs out when the Log out button is clicked", async () => {
    const user = userEvent.setup();
    const logoutSpy = vi.spyOn(api, "logout").mockResolvedValue(undefined);
    renderSignedIn();

    await screen.findByLabelText(/email address/i);
    await user.click(screen.getByRole("button", { name: /log out/i }));

    expect(await screen.findByText("login page")).toBeInTheDocument();
    expect(logoutSpy).toHaveBeenCalledWith();
  });
});
