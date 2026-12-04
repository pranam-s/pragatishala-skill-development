import { Box, Button, Field, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link as RouterLink } from "react-router";
import { api } from "../api/client";
import { EMAIL_PATTERN } from "../utils/validation";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Password-recovery request page. Surfaces uniform confirmation messages in a
 * persistent `role="status"` live region without leaking account existence.
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [invalidEmail, setInvalidEmail] = useState(false);
  const [busy, setBusy] = useState(false);

  function showError(message: string) {
    setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setInvalidEmail(false);
    setStatusMessage("");

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setInvalidEmail(true);
      showError("Please enter a valid email address.");
      return;
    }

    setBusy(true);
    try {
      const response = await api.forgotPassword(trimmedEmail);
      setStatusMessage(response.message);
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "Unable to send reset link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box maxW="md" mx="auto" w="full">
      <Box
        bg="bg.panel"
        borderWidth="1px"
        borderColor="border.subtle"
        borderRadius="xl"
        p={{ base: 6, md: 8 }}
        boxShadow="xs"
      >
        <Stack gap={6}>
          <Stack gap={2}>
            <Heading as="h1" size="2xl">
              Reset your password
            </Heading>
            <Text color="fg.muted">
              Enter your account email address and we will send a password reset link if an account
              matches.
            </Text>
          </Stack>

          {errorState ? (
            <Box
              key={errorState.nonce}
              role="alert"
              bg="#FEF2F2"
              borderWidth="1px"
              borderColor="#FCA5A5"
              borderRadius="md"
              p={3}
            >
              <Text color="fg.error" fontWeight="semibold">
                {errorState.message}
              </Text>
            </Box>
          ) : null}

          <Box
            role="status"
            aria-live="polite"
            bg={statusMessage ? "forest.subtle" : undefined}
            borderWidth={statusMessage ? "1px" : 0}
            borderColor={statusMessage ? "forest.emphasized" : undefined}
            borderRadius="md"
            p={statusMessage ? 3 : 0}
          >
            {statusMessage ? (
              <Text color="fg.success" fontWeight="semibold">
                {statusMessage}
              </Text>
            ) : null}
          </Box>

          <form onSubmit={handleSubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="forgot-email" required invalid={invalidEmail}>
                <Field.Label>
                  Email address <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="email"
                  name="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={320}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (invalidEmail) setInvalidEmail(false);
                    if (statusMessage) setStatusMessage("");
                  }}
                  disabled={busy}
                />
              </Field.Root>

              <Button
                type="submit"
                bg="brand.solid"
                color="brand.contrast"
                _hover={{ bg: "brand.fg" }}
                _active={{ bg: "brand.700" }}
                size="lg"
                loading={busy}
                loadingText="Sending…"
                width="full"
              >
                Send reset link
              </Button>
            </Stack>
          </form>

          <Text fontSize="sm">
            <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
              <RouterLink to="/login">Back to sign in</RouterLink>
            </Link>
          </Text>
        </Stack>
      </Box>
    </Box>
  );
}
