/**
 * Ensure post-login/post-registration redirects stay strictly within the app's
 * own origin (starting with a single `/` and never `//`).
 */
export function resolveSafeRedirect(from: unknown, fallback = "/assessment"): string {
  if (typeof from === "string" && from.startsWith("/") && !from.startsWith("//")) {
    return from;
  }
  return fallback;
}
