import { Box, Button, Field, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthContext";
import { resolveSafeRedirect } from "../utils/navigation";
import { EMAIL_PATTERN } from "../utils/validation";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Sign-in page. Fully keyboard operable: labelled inputs, client-side required
 * and email format validation, a visible submit button, and an inline error
 * region announced by screen readers.
 */
export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [invalidField, setInvalidField] = useState<"email" | "password" | null>(null);
  const [busy, setBusy] = useState(false);

  const from = resolveSafeRedirect((location.state as { from?: unknown } | null)?.from);

  function showError(message: string) {
    setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setInvalidField(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setInvalidField("email");
      showError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setInvalidField("password");
      showError("Please enter your password.");
      return;
    }

    setBusy(true);
    try {
      await login(trimmedEmail, password);
      navigate(from, { replace: true });
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "Unable to sign in.");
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
              Sign in
            </Heading>
            <Text color="fg.muted">
              Welcome back. Sign in to run assessments and build your learning path.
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

          <form onSubmit={handleSubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="login-email" required invalid={invalidField === "email"}>
                <Field.Label>
                  Email address <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="email"
                  name="email"
                  autoComplete="email"
                  maxLength={320}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (invalidField === "email") setInvalidField(null);
                  }}
                  disabled={busy}
                />
              </Field.Root>

              <Field.Root id="login-password" required invalid={invalidField === "password"}>
                <Field.Label>
                  Password <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  maxLength={128}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (invalidField === "password") setInvalidField(null);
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
                loadingText="Signing in…"
                width="full"
              >
                Sign in
              </Button>
            </Stack>
          </form>

          <Stack gap={2} fontSize="sm">
            <Text>
              <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
                <RouterLink to="/forgot-password">Forgot password?</RouterLink>
              </Link>
            </Text>
            <Text>
              New here?{" "}
              <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
                <RouterLink to="/register" state={location.state}>
                  Create an account
                </RouterLink>
              </Link>
            </Text>
          </Stack>
        </Stack>
      </Box>
    </Box>
  );
}
