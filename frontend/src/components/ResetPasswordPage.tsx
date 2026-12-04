import { Box, Button, Field, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link as RouterLink, useSearchParams } from "react-router";
import { api, clearSession } from "../api/client";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Password reset completion page. Reads `?token=...` from the URL or accepts
 * a pasted token, updates the password, and clears any existing local session.
 */
export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const [token, setToken] = useState(() => searchParams.get("token") ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [invalidField, setInvalidField] = useState<"token" | "password" | null>(null);
  const [busy, setBusy] = useState(false);

  function showError(message: string) {
    setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setInvalidField(null);
    setStatusMessage("");

    const trimmedToken = token.trim();
    if (!trimmedToken) {
      setInvalidField("token");
      showError("Please enter your password reset token.");
      return;
    }
    if (newPassword.length < 8) {
      setInvalidField("password");
      showError("New password must be at least 8 characters long.");
      return;
    }

    setBusy(true);
    try {
      const response = await api.resetPassword(trimmedToken, newPassword);
      clearSession();
      setStatusMessage(response.message);
      setNewPassword("");
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "Unable to reset password.");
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
              Choose a new password
            </Heading>
            <Text color="fg.muted">
              Enter your reset token and choose a new password of at least 8 characters.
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
              <Field.Root id="reset-token" required invalid={invalidField === "token"}>
                <Field.Label>
                  Reset token <Field.RequiredIndicator />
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
                  disabled={busy}
                />
                <Field.HelperText color="fg.muted">
                  Pre-filled from your email link, or paste the token here.
                </Field.HelperText>
              </Field.Root>

              <Field.Root id="reset-password" required invalid={invalidField === "password"}>
                <Field.Label>
                  New password <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="password"
                  name="new-password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={newPassword}
                  onChange={(event) => {
                    setNewPassword(event.target.value);
                    if (invalidField === "password") setInvalidField(null);
                  }}
                  disabled={busy}
                />
                <Field.HelperText color="fg.muted">At least 8 characters.</Field.HelperText>
              </Field.Root>

              <Button
                type="submit"
                bg="brand.solid"
                color="brand.contrast"
                _hover={{ bg: "brand.fg" }}
                _active={{ bg: "brand.700" }}
                size="lg"
                loading={busy}
                loadingText="Resetting…"
                width="full"
              >
                Reset password
              </Button>
            </Stack>
          </form>

          <Stack gap={2} fontSize="sm">
            <Text>
              <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
                <RouterLink to="/login">Sign in</RouterLink>
              </Link>
            </Text>
            <Text>
              Need a fresh link?{" "}
              <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
                <RouterLink to="/forgot-password">Request another reset email</RouterLink>
              </Link>
            </Text>
          </Stack>
        </Stack>
      </Box>
    </Box>
  );
}
