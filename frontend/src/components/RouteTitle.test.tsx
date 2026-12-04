import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import RouteTitle from "./RouteTitle";

afterEach(() => {
  document.title = "";
});

function renderAt(route: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <RouteTitle />
      <Routes>
        <Route path="*" element={<div>page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("RouteTitle", () => {
  it("sets a page-specific title for known routes", () => {
    renderAt("/login");
    expect(document.title).toBe("Sign in — PragatiShala");
  });

  it("titles the resumes, market, and profile pages", () => {
    renderAt("/resumes");
    expect(document.title).toBe("Resumes — PragatiShala");

    renderAt("/market");
    expect(document.title).toBe("Market insights — PragatiShala");

    renderAt("/profile");
    expect(document.title).toBe("Profile — PragatiShala");
  });

  it("titles the recovery and verification pages", () => {
    renderAt("/forgot-password");
    expect(document.title).toBe("Forgot password — PragatiShala");

    renderAt("/reset-password");
    expect(document.title).toBe("Reset password — PragatiShala");

    renderAt("/verify-email");
    expect(document.title).toBe("Verify email — PragatiShala");
  });

  it("sets a clear not-found title for unknown routes", () => {
    renderAt("/nowhere");
    expect(document.title).toBe("Page not found — PragatiShala");
  });
});
