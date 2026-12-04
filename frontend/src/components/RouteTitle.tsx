import { useEffect } from "react";
import { useLocation } from "react-router";

const TITLES: Record<string, string> = {
  "/": "Home",
  "/login": "Sign in",
  "/register": "Create your account",
  "/forgot-password": "Forgot password",
  "/reset-password": "Reset password",
  "/verify-email": "Verify email",
  "/assessment": "Skill assessment",
  "/learning-path": "Learning path",
  "/resumes": "Resumes",
  "/market": "Market insights",
  "/profile": "Profile",
};

/**
 * Keeps `document.title` in sync with the route. Screen readers surface the
 * title on navigation, which restores the page-context cue that SPAs otherwise
 * lose compared to multi-page sites.
 */
export default function RouteTitle() {
  const { pathname } = useLocation();

  useEffect(() => {
    const page = TITLES[pathname] ?? "Page not found";
    document.title = `${page} — PragatiShala`;
  }, [pathname]);

  return null;
}
