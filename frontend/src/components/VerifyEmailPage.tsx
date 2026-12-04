import { Box, Button, Field, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import { Link as RouterLink, useSearchParams } from "react-router";
import { api } from "../api/client";
import type { MessageResponse } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { EMAIL_PATTERN } from "../utils/validation";

interface AlertState {
  message: string;
  nonce: number;
}

// Deduplicates automatic single-use token verification across React 19 StrictMode mounts.
const pendingAutoVerifies = new Map<string, Promise<MessageResponse>>();

function verifyOnce(token: string): Promise<MessageResponse> {
  const existing = pendingAutoVerifies.get(token);
  if (existing) {
    return existing;
  }
  const promise = api.verifyEmail(token).finally(() => {
    pendingAutoVerifies.delete(token);
  });
  pendingAutoVerifies.set(token, promise);
  return promise;
}

/**
 * Email verification page. Automatically verifies `?token=...` links once,
 * supports manual token verification, and provides a resend verification form.
 */
export default function VerifyEmailPage() {
  const { user, refreshUser } = useAuth();
  const [searchParams] = useSearchParams();
  const queryToken = (searchParams.get("token") ?? "").trim();

  const [token, setToken] = useState(queryToken);
  const [resendEmail, setResendEmail] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [invalidField, setInvalidField] = useState<"token" | "email" | null>(null);
  const [busyVerify, setBusyVerify] = useState(false);
  const [busyResend, setBusyResend] = useState(false);

  const showError = useCallback((message: string) => {
    setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    if (!queryToken) return;
    let cancelled = false;
    setBusyVerify(true);
    verifyOnce(queryToken)
      .then(async (res) => {
        if (cancelled) return;
        setStatusMessage(res.message);
        await refreshUser();
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        showError(cause instanceof Error ? cause.message : "Unable to verify email.");
      })
      .finally(() => {
        if (!cancelled) setBusyVerify(false);
      });
    return () => {
      cancelled = true;
    };
  }, [queryToken, refreshUser, showError]);

  async function handleVerifySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setInvalidField(null);
    setStatusMessage("");

    const trimmedToken = token.trim();
    if (!trimmedToken) {
      setInvalidField("token");
      showError("Please enter your verification token.");
      return;
    }

    setBusyVerify(true);
    try {
      const response = await api.verifyEmail(trimmedToken);
      setStatusMessage(response.message);
      await refreshUser();
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "Unable to verify email.");
    } finally {
      setBusyVerify(false);
    }
  }

  async function handleResendSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setInvalidField(null);
    setStatusMessage("");

    const trimmedEmail = resendEmail.trim();
    if (!user && (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail))) {
      setInvalidField("email");
      showError("Please enter a valid email address.");
      return;
    }

    setBusyResend(true);
    try {
      const response = await api.requestEmailVerification(user ? undefined : trimmedEmail);
      setStatusMessage(response.message);
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "Unable to send verification email.");
    } finally {
      setBusyResend(false);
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
              Verify your email
            </Heading>
            <Text color="fg.muted">
              Confirm your email address with the verification token from your inbox, or request a
              new link.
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

          <form onSubmit={handleVerifySubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="verify-token" required invalid={invalidField === "token"}>
                <Field.Label>
                  Verification token <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="text"
                  name="token"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={512}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={token}
                  onChange={(event) => {
                    setToken(event.target.value);
                    if (invalidField === "token") setInvalidField(null);
                  }}
                  disabled={busyVerify || busyResend}
                />
                <Field.HelperText color="fg.muted">
                  Pre-filled from your verification link, or paste the token manually.
                </Field.HelperText>
              </Field.Root>

              <Button
                type="submit"
                bg="brand.solid"
                color="brand.contrast"
                _hover={{ bg: "brand.fg" }}
                _active={{ bg: "brand.700" }}
                size="lg"
                loading={busyVerify}
                loadingText="Verifying…"
                disabled={busyResend}
                width="full"
              >
                Verify email
              </Button>
            </Stack>
          </form>

          <Box borderTopWidth="1px" borderColor="border.subtle" pt={5}>
            <form onSubmit={handleResendSubmit} noValidate>
              <Stack gap={4}>
                <Heading as="h2" size="md">
                  Need a new verification link?
                </Heading>
                {user ? (
                  <Text fontSize="sm" color="fg.muted">
                    Send a fresh verification link to {user.email}.
                  </Text>
                ) : (
                  <Field.Root id="verify-resend-email" required invalid={invalidField === "email"}>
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
                      value={resendEmail}
                      onChange={(event) => {
                        setResendEmail(event.target.value);
                        if (invalidField === "email") setInvalidField(null);
                      }}
                      disabled={busyVerify || busyResend}
                    />
                  </Field.Root>
                )}
                <Button
                  type="submit"
                  variant="outline"
                  borderColor="#6B7280"
                  color="fg"
                  loading={busyResend}
                  loadingText="Sending…"
                  disabled={busyVerify}
                >
                  Resend verification email
                </Button>
              </Stack>
            </form>
          </Box>

          <Text fontSize="sm">
            <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
              <RouterLink to={user ? "/profile" : "/login"}>
                {user ? "Back to profile" : "Back to sign in"}
              </RouterLink>
            </Link>
          </Text>
        </Stack>
      </Box>
    </Box>
  );
}
