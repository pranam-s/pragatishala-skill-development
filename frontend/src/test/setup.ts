import { beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";

// Reset storage between tests for isolation.
beforeEach(() => {
  localStorage.clear();
});
