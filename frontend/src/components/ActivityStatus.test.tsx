import { ChakraProvider } from "@chakra-ui/react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { mockUser, renderWithProviders } from "../test/helpers";
import { system } from "../theme";
import ActivityStatus from "./ActivityStatus";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("ActivityStatus", () => {
  it("renders nothing when signed out", () => {
    const subscribeSpy = vi.spyOn(api, "subscribeEvents");
    renderWithProviders(<ActivityStatus />);
    expect(subscribeSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/Live activity:/i)).not.toBeInTheDocument();
  });

  it("displays completion events, ignores unrelated event types, and dismisses cleanly", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "subscribeEvents").mockImplementation(async ({ onOpen, onEvent }) => {
      onOpen?.();
      onEvent({ type: "ping", message: "ignored", payload: {} });
      onEvent({
        type: "learning_path.completed",
        message: "Learning path #3 generated",
        payload: { learning_path_id: 3 },
      });
    });

    renderWithProviders(<ActivityStatus />, { withUser: true });

    expect(
      await screen.findByText(/Live activity: Learning path #3 generated/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByText(/Live activity:/i)).not.toBeInTheDocument();
  });

  it("reconnects on clean stream close (done: true) and resets attempts when onOpen fires", async () => {
    vi.useFakeTimers();
    localStorage.setItem("pragatishala.access_token", "access-token");
    localStorage.setItem("pragatishala.refresh_token", "refresh-token");
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    let calls = 0;
    const subscribeSpy = vi
      .spyOn(api, "subscribeEvents")
      .mockImplementation(async ({ onOpen, onError }) => {
        calls += 1;
        if (calls <= 2) {
          onError?.(new Error("transient network drop"));
          return;
        }
        if (calls === 3) {
          // Stream opens (resets attempts to 0), then closes cleanly (done: true).
          onOpen?.();
          return;
        }
        if (calls === 4) {
          onOpen?.();
          return;
        }
        // Keep 5th attempt open until unmount.
        await new Promise(() => undefined);
      });

    const { unmount } = render(
      <ChakraProvider value={system}>
        <AuthProvider>
          <ActivityStatus />
        </AuthProvider>
      </ChakraProvider>,
    );

    // Flush bootstrap me() promise and initial connect().
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(1);

    // Attempt 1 failed -> 2000ms backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(2);

    // Attempt 2 failed -> 4000ms backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(3);

    // Attempt 3 called onOpen() (reset attempts=0), then closed cleanly -> 2000ms reconnect!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(4);

    // Attempt 4 also called onOpen() and closed cleanly -> still reconnects in 2000ms!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(5);

    unmount();
  });

  it.each([401, 403, 429])(
    "does not reconnect when subscribeEvents fails with HTTP %s",
    async (status) => {
      vi.useFakeTimers();
      localStorage.setItem("pragatishala.access_token", "access-token");
      localStorage.setItem("pragatishala.refresh_token", "refresh-token");
      vi.spyOn(api, "me").mockResolvedValue(mockUser);

      const subscribeSpy = vi
        .spyOn(api, "subscribeEvents")
        .mockImplementation(async ({ onError }) => {
          onError?.(new ApiError(status, `HTTP ${status}`));
        });

      render(
        <ChakraProvider value={system}>
          <AuthProvider>
            <ActivityStatus />
          </AuthProvider>
        </ChakraProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(subscribeSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(subscribeSpy).toHaveBeenCalledTimes(1);
    },
  );

  it("caps consecutive retries at 3 when onOpen never fires", async () => {
    vi.useFakeTimers();
    localStorage.setItem("pragatishala.access_token", "access-token");
    localStorage.setItem("pragatishala.refresh_token", "refresh-token");
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    const subscribeSpy = vi
      .spyOn(api, "subscribeEvents")
      .mockImplementation(async ({ onError }) => {
        onError?.(new Error("offline"));
      });

    render(
      <ChakraProvider value={system}>
        <AuthProvider>
          <ActivityStatus />
        </AuthProvider>
      </ChakraProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 + 4000 + 8000 + 16_000);
    });
    expect(subscribeSpy).toHaveBeenCalledTimes(4);
  });
});
