import { Box, Button, Container, Flex, Text } from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { ApiError, api } from "../api/client";
import type { PlatformEvent } from "../api/types";
import { useAuth } from "../auth/AuthContext";

/**
 * Subscribes to the user's SSE stream while signed in and announces background
 * completion events (`assessment.completed`, `learning_path.completed`,
 * `resume.completed`) in a polite live region without stealing focus.
 */
export default function ActivityStatus() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [latestEvent, setLatestEvent] = useState<PlatformEvent | null>(null);

  useEffect(() => {
    if (userId === null) {
      setLatestEvent(null);
      return;
    }

    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;

    function scheduleReconnect() {
      if (controller.signal.aborted || attempts >= 3) return;
      const delayMs = 2000 * 2 ** attempts;
      attempts += 1;
      retryTimer = setTimeout(() => {
        void connect();
      }, delayMs);
    }

    async function connect() {
      if (controller.signal.aborted) return;
      let errored = false;
      await api.subscribeEvents({
        signal: controller.signal,
        onOpen() {
          attempts = 0;
        },
        onEvent(event) {
          attempts = 0;
          if (
            event.type === "assessment.completed" ||
            event.type === "learning_path.completed" ||
            event.type === "resume.completed"
          ) {
            setLatestEvent(event);
          }
        },
        onError(error) {
          errored = true;
          if (controller.signal.aborted) return;
          if (
            error instanceof ApiError &&
            (error.status === 401 || error.status === 403 || error.status === 429)
          ) {
            return;
          }
          scheduleReconnect();
        },
      });
      if (!errored && !controller.signal.aborted) {
        scheduleReconnect();
      }
    }

    void connect();

    return () => {
      controller.abort();
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
      }
    };
  }, [userId]);

  if (!user) {
    return null;
  }

  return (
    <Box aria-live="polite" aria-atomic="true">
      {latestEvent ? (
        <Box
          bg="forest.subtle"
          borderBottomWidth="1px"
          borderColor="forest.emphasized"
          py={2}
          px={{ base: 4, md: 6 }}
        >
          <Container maxW="6xl" px={0}>
            <Flex align="center" justify="space-between" gap={3} wrap="wrap">
              <Text fontSize="sm" color="forest.solid" fontWeight="medium">
                Live activity: {latestEvent.message}
              </Text>
              <Button
                type="button"
                size="xs"
                variant="outline"
                borderColor="forest.solid"
                color="forest.solid"
                onClick={() => setLatestEvent(null)}
              >
                Dismiss
              </Button>
            </Flex>
          </Container>
        </Box>
      ) : null}
    </Box>
  );
}
