import {
  Box,
  Button,
  Field,
  Heading,
  Input,
  Link,
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import { EXPERIENCE_LEVELS } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { resolveSafeRedirect } from "../utils/navigation";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Registration page. Creates the account, signs the user in, and routes them
 * to their dashboard (or validated `state.from`). All inputs are labelled and
 * client-side validation errors appear in an inline `role="alert"` region.
 */
export default function RegistrationPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [experienceLevel, setExperienceLevel] = useState("");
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
    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }

    setBusy(true);
    try {
      await register({
        email: trimmedEmail,
        password,
        full_name: fullName.trim(),
        target_role: targetRole.trim() || null,
        experience_level: experienceLevel || null,
      });
      navigate(from, { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create the account.");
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
              Create your account
            </Heading>
            <Text color="fg.muted">
              Tell us a little about yourself so we can tailor assessments and roadmaps.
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
              <Field.Root id="register-name">
                <Field.Label>Full name</Field.Label>
                <Input
                  type="text"
                  name="name"
                  autoComplete="name"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Field.Root id="register-email" required>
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

              <Field.Root id="register-password" required>
                <Field.Label>
                  Password <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="password"
                  name="password"
                  autoComplete="new-password"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
                <Field.HelperText color="fg.muted">At least 8 characters.</Field.HelperText>
              </Field.Root>

              <Field.Root id="register-target-role">
                <Field.Label>Target role (optional)</Field.Label>
                <Input
                  type="text"
                  name="target-role"
                  placeholder="e.g. Data Analyst"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={targetRole}
                  onChange={(event) => setTargetRole(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Field.Root id="register-experience">
                <Field.Label>Experience level (optional)</Field.Label>
                <NativeSelect.Root disabled={busy}>
                  <NativeSelect.Field
                    name="experience-level"
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={experienceLevel}
                    onChange={(event) => setExperienceLevel(event.target.value)}
                  >
                    <option value="">Prefer not to say</option>
                    {EXPERIENCE_LEVELS.map((level) => (
                      <option key={level.value} value={level.value}>
                        {level.label}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </Field.Root>

              <Button
                type="submit"
                bg="#B8421B"
                color="#FFFFFF"
                _hover={{ bg: "#9A3412" }}
                _active={{ bg: "#7C2D12" }}
                size="lg"
                loading={busy}
                loadingText="Creating account…"
                width="full"
              >
                Create account
              </Button>
            </Stack>
          </form>

          <Text fontSize="sm">
            Already have an account?{" "}
            <Link asChild color="#9A3412" fontWeight="semibold" textDecoration="underline">
              <RouterLink to="/login" state={location.state}>
                Sign in
              </RouterLink>
            </Link>
          </Text>
        </Stack>
      </Box>
    </Box>
  );
}
