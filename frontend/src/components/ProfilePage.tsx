import { Box, Button, Field, Heading, Input, NativeSelect, Stack, Text } from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { EXPERIENCE_LEVELS } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateLabel } from "../utils/format";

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
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setTargetRole(user.target_role ?? "");
    setExperienceLevel(user.experience_level ?? "");
  }, [user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setBusy(true);
    try {
      await updateProfile({
        full_name: fullName.trim(),
        target_role: targetRole.trim() || null,
        experience_level: experienceLevel || null,
      });
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await logout();
    navigate("/login");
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

          {saved ? (
            <Box
              role="status"
              bg="#ECF7F5"
              borderWidth="1px"
              borderColor="#A5D8D0"
              borderRadius="md"
              p={3}
            >
              <Text color="fg.success" fontWeight="semibold">
                Profile saved.
              </Text>
            </Box>
          ) : null}

          <form onSubmit={handleSubmit} noValidate>
            <Stack gap={4}>
              <Field.Root id="profile-email">
                <Field.Label>Email address</Field.Label>
                <Input
                  type="email"
                  value={user.email}
                  readOnly
                  bg="bg.subtle"
                  borderColor="#6B7280"
                />
                <Field.HelperText color="fg.muted">Your email cannot be changed.</Field.HelperText>
              </Field.Root>

              <Field.Root id="profile-name">
                <Field.Label>Full name</Field.Label>
                <Input
                  type="text"
                  name="full-name"
                  autoComplete="name"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Field.Root id="profile-target-role">
                <Field.Label>Target role</Field.Label>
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
                <Field.HelperText color="fg.muted">
                  Used as the default target for new assessments.
                </Field.HelperText>
              </Field.Root>

              <Field.Root id="profile-experience">
                <Field.Label>Experience level</Field.Label>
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
                loading={busy}
                loadingText="Saving…"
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
            onClick={handleLogout}
          >
            Log out
          </Button>
        </Stack>
      </Box>
    </Box>
  );
}
