import {
  Badge,
  Box,
  Button,
  Field,
  Flex,
  Heading,
  Input,
  Link,
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate } from "react-router";
import { api } from "../api/client";
import { EXPERIENCE_LEVELS } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateLabel } from "../utils/format";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Profile management: edit the fields the backend exposes. The email address
 * is the immutable account identifier and is shown read-only.
 */
export default function ProfilePage() {
  const { user, updateProfile, logout } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [targetRole, setTargetRole] = useState(user?.target_role ?? "");
  const [experienceLevel, setExperienceLevel] = useState(user?.experience_level ?? "");
  const [savedMessage, setSavedMessage] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setTargetRole(user.target_role ?? "");
    setExperienceLevel(user.experience_level ?? "");
  }, [user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorState(null);
    setSavedMessage("");
    setBusy(true);
    try {
      await updateProfile({
        full_name: fullName.trim(),
        target_role: targetRole.trim() || null,
        experience_level: experienceLevel || null,
      });
      setSavedMessage("Profile saved.");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to save.";
      setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
    } finally {
      setBusy(false);
    }
  }

  async function handleResendVerification() {
    if (resendingVerification) return;
    setErrorState(null);
    setSavedMessage("");
    setResendingVerification(true);
    try {
      const response = await api.requestEmailVerification();
      setSavedMessage(response.message);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to send verification email.";
      setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
    } finally {
      setResendingVerification(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }

  if (!user) return null;

  const memberSince = formatDateLabel(user.created_at);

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
          <Heading as="h1" size="2xl">
            Your profile
          </Heading>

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
            bg={savedMessage ? "forest.subtle" : undefined}
            borderWidth={savedMessage ? "1px" : 0}
            borderColor={savedMessage ? "forest.emphasized" : undefined}
            borderRadius="md"
            p={savedMessage ? 3 : 0}
          >
            {savedMessage ? (
              <Text color="fg.success" fontWeight="semibold">
                {savedMessage}
              </Text>
            ) : null}
          </Box>

          <form onSubmit={handleSubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="profile-email">
                <Flex align="center" justify="space-between" gap={2} wrap="wrap">
                  <Field.Label>Email address</Field.Label>
                  <Badge
                    bg={user.email_verified ? "forest.subtle" : "brand.subtle"}
                    color={user.email_verified ? "forest.fg" : "brand.fg"}
                    borderWidth="1px"
                    borderColor={user.email_verified ? "forest.emphasized" : "brand.emphasized"}
                    px={2.5}
                    py={0.5}
                    borderRadius="full"
                    fontSize="xs"
                    fontWeight="semibold"
                  >
                    {user.email_verified ? "Verified" : "Not verified"}
                  </Badge>
                </Flex>
                <Input
                  type="email"
                  value={user.email}
                  readOnly
                  bg="bg.subtle"
                  borderColor="#6B7280"
                />
                <Field.HelperText color="fg.muted">Your email cannot be changed.</Field.HelperText>
              </Field.Root>

              {!user.email_verified ? (
                <Flex align="center" gap={3} wrap="wrap">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    borderColor="#6B7280"
                    color="fg"
                    loading={resendingVerification}
                    loadingText="Sending…"
                    disabled={busy || loggingOut}
                    onClick={handleResendVerification}
                  >
                    Resend verification email
                  </Button>
                  <Link
                    asChild
                    fontSize="sm"
                    color="brand.fg"
                    fontWeight="semibold"
                    textDecoration="underline"
                  >
                    <RouterLink to="/verify-email">Enter verification token</RouterLink>
                  </Link>
                </Flex>
              ) : null}

              <Field.Root id="profile-name">
                <Field.Label>Full name</Field.Label>
                <Input
                  type="text"
                  name="full-name"
                  autoComplete="name"
                  maxLength={200}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={fullName}
                  onChange={(event) => {
                    setFullName(event.target.value);
                    if (savedMessage) setSavedMessage("");
                  }}
                  disabled={busy || loggingOut}
                />
              </Field.Root>

              <Field.Root id="profile-target-role">
                <Field.Label>Target role</Field.Label>
                <Input
                  type="text"
                  name="target-role"
                  placeholder="e.g. Data Analyst"
                  maxLength={120}
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={targetRole}
                  onChange={(event) => {
                    setTargetRole(event.target.value);
                    if (savedMessage) setSavedMessage("");
                  }}
                  disabled={busy || loggingOut}
                />
                <Field.HelperText color="fg.muted">
                  Used as the default target for new assessments.
                </Field.HelperText>
              </Field.Root>

              <Field.Root id="profile-experience">
                <Field.Label>Experience level</Field.Label>
                <NativeSelect.Root disabled={busy || loggingOut}>
                  <NativeSelect.Field
                    name="experience-level"
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={experienceLevel}
                    onChange={(event) => {
                      setExperienceLevel(event.target.value);
                      if (savedMessage) setSavedMessage("");
                    }}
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
                bg="brand.solid"
                color="brand.contrast"
                _hover={{ bg: "brand.fg" }}
                _active={{ bg: "brand.700" }}
                loading={busy}
                loadingText="Saving…"
                disabled={loggingOut}
              >
                Save changes
              </Button>
            </Stack>
          </form>

          {memberSince ? (
            <Text fontSize="sm" color="fg.muted">
              Member since {memberSince}.
            </Text>
          ) : null}

          <Button
            type="button"
            variant="outline"
            borderColor="#6B7280"
            color="fg"
            disabled={loggingOut}
            onClick={handleLogout}
          >
            Log out
          </Button>
        </Stack>
      </Box>
    </Box>
  );
}
