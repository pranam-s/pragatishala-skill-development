import { Box, Button, Field, Heading, Input, Link, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { resolveSafeRedirect } from "../utils/navigation";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from = resolveSafeRedirect((location.state as { from?: unknown } | null)?.from);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setBusy(true);
    try {
      await login(trimmedEmail, password);
      navigate(from, { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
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

          {error ? (
            <Box
              role="alert"
              bg="#FEF2F2"
              borderWidth="1px"
              borderColor="#FCA5A5"
              borderRadius="md"
              p={3}
            >
              <Text color="fg.error" fontWeight="semibold">
                {error}
              </Text>
            </Box>
          ) : null}

          <form onSubmit={handleSubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="login-email" required>
                <Field.Label>
                  Email address <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="email"
                  name="email"
                  autoComplete="email"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Field.Root id="login-password" required>
                <Field.Label>
                  Password <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Button
                type="submit"
                bg="#B8421B"
                color="#FFFFFF"
                _hover={{ bg: "#9A3412" }}
                _active={{ bg: "#7C2D12" }}
                size="lg"
                loading={busy}
                loadingText="Signing in…"
                width="full"
              >
                Sign in
              </Button>
            </Stack>
          </form>

          <Text fontSize="sm">
            New here?{" "}
            <Link asChild color="#9A3412" fontWeight="semibold" textDecoration="underline">
              <RouterLink to="/register" state={location.state}>
                Create an account
              </RouterLink>
            </Link>
          </Text>
        </Stack>
      </Box>
    </Box>
  );
}
