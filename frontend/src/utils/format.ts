/** Shared formatting and URL sanitization helpers across pages. */

export function formatEngineLabel(engineUsed: string): string {
  return engineUsed === "rule_based" ? "offline rule-based" : engineUsed;
}

export function formatDateLabel(iso: string): string | null {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toLocaleDateString();
}

export function formatDateTimeLabel(iso: string): string | null {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toLocaleString();
}

/**
 * Only allow absolute `http:` or `https:` URLs to be rendered as links; plain
 * text titles or unsafe schemes such as `javascript:` or `data:` return null.
 */
export function safeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // Plain text resource title or invalid URL.
  }
  return null;
}

/**
 * Assign deterministic, occurrence-numbered React keys without using raw array
 * indices so duplicate AI-returned strings stay unique across renders.
 */
export function withStableKeys<T>(
  items: readonly T[],
  getBase: (item: T) => string,
): Array<{ key: string; item: T }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = getBase(item);
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return { key: `${base}#${seen}`, item };
  });
}
