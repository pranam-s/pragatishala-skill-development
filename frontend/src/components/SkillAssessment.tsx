import {
  Box,
  Button,
  Container,
  Field,
  Flex,
  Heading,
  Input,
  Link,
  List,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { api } from "../api/client";
import type { Assessment } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateLabel, withStableKeys } from "../utils/format";
import EngineBadge from "./EngineBadge";

const MIN_LENGTH = 20;

/**
 * Skill assessment: submit a free-form skills narrative, browse past
 * assessments, and inspect structured skill scores, strengths, gaps, and
 * recommended roles. Status updates are announced via a polite live region.
 */
export default function SkillAssessment() {
  const { user } = useAuth();
  const [narrative, setNarrative] = useState("");
  const [targetRole, setTargetRole] = useState(user?.target_role ?? "");
  const [targetRoleTouched, setTargetRoleTouched] = useState(false);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [history, setHistory] = useState<Assessment[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!targetRoleTouched && user?.target_role) {
      setTargetRole(user.target_role);
    }
  }, [user, targetRoleTouched]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setHistoryLoading(true);
    api
      .listAssessments()
      .then((rows) => {
        if (cancelled) return;
        setHistory(rows);
        setAssessment((current) => current ?? rows[0] ?? null);
      })
      .catch(() => {
        // Non-blocking: user can still submit a fresh assessment.
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (narrative.trim().length < MIN_LENGTH) {
      setError(
        `Please enter at least ${MIN_LENGTH} non-space characters describing your skills and experience.`,
      );
      return;
    }

    const effectiveRole = (
      targetRoleTouched ? targetRole : targetRole || user?.target_role || ""
    ).trim();

    setBusy(true);
    setStatusMessage("Analysing your skills; results will appear shortly.");
    try {
      const result = await api.runAssessment(narrative.trim(), effectiveRole || null);
      setAssessment(result);
      setHistory((prev) => [result, ...prev.filter((item) => item.id !== result.id)]);
      const score = result.result?.readiness_score;
      setStatusMessage(
        score !== undefined
          ? `Assessment #${result.id} complete. Readiness score ${score} out of 100.`
          : `Assessment #${result.id} complete.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to run the assessment.");
      setStatusMessage("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Container maxW="5xl" px={0}>
      <Stack gap={8}>
        <Stack gap={2}>
          <Heading as="h1" size="2xl">
            Skill assessment
          </Heading>
          <Text color="fg.muted" maxW="3xl">
            Describe your skills, studies, and project experience in your own words. We analyse the
            text and estimate where you stand for your target role
            {user?.target_role ? ` (${user.target_role})` : ""}.
          </Text>
        </Stack>

        <Box
          bg="bg.panel"
          borderWidth="1px"
          borderColor="border.subtle"
          borderRadius="xl"
          p={{ base: 5, md: 7 }}
          boxShadow="xs"
        >
          <Stack gap={5}>
            <Heading as="h2" size="lg">
              Run a new assessment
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

            <form onSubmit={handleSubmit} noValidate>
              <Stack gap={4}>
                <Field.Root id="assessment-target-role">
                  <Field.Label>Target role (optional)</Field.Label>
                  <Input
                    type="text"
                    name="target-role"
                    placeholder="e.g. Backend Developer, Data Analyst"
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={targetRole}
                    onChange={(event) => {
                      setTargetRoleTouched(true);
                      setTargetRole(event.target.value);
                    }}
                    disabled={busy}
                  />
                  <Field.HelperText color="fg.muted">
                    Defaults to your profile target role if left unchanged.
                  </Field.HelperText>
                </Field.Root>

                <Field.Root id="assessment-input" required>
                  <Field.Label>
                    Your skills and experience <Field.RequiredIndicator />
                  </Field.Label>
                  <Textarea
                    name="narrative"
                    rows={7}
                    minLength={MIN_LENGTH}
                    maxLength={8000}
                    placeholder="e.g. I have been building Python APIs with FastAPI and PostgreSQL for 2 years, writing pytest tests and Dockerfiles…"
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={narrative}
                    onChange={(event) => setNarrative(event.target.value)}
                    disabled={busy}
                  />
                  <Field.HelperText color="fg.muted">
                    At least {MIN_LENGTH} characters ({narrative.trim().length} entered).
                  </Field.HelperText>
                </Field.Root>

                <div>
                  <Button
                    type="submit"
                    bg="#B8421B"
                    color="#FFFFFF"
                    _hover={{ bg: "#9A3412" }}
                    _active={{ bg: "#7C2D12" }}
                    size="lg"
                    loading={busy}
                    loadingText="Analysing…"
                  >
                    Assess my skills
                  </Button>
                </div>
              </Stack>
            </form>

            <Text aria-live="polite" fontSize="sm" color="fg.muted" minH="1.25rem">
              {statusMessage}
            </Text>
          </Stack>
        </Box>

        {history.length > 0 || historyLoading ? (
          <Box
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="xl"
            p={{ base: 5, md: 6 }}
            boxShadow="xs"
          >
            <Stack gap={4}>
              <Heading as="h2" size="lg">
                Assessment history
              </Heading>
              {historyLoading ? (
                <Text fontSize="sm" color="fg.muted">
                  Loading saved assessments…
                </Text>
              ) : (
                <Flex gap={3} wrap="wrap" role="group" aria-label="Saved assessments">
                  {history.map((item) => {
                    const selected = assessment?.id === item.id;
                    const created = formatDateLabel(item.created_at);
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        size="sm"
                        whiteSpace="normal"
                        h="auto"
                        minH={8}
                        py={1.5}
                        textAlign="left"
                        maxW="full"
                        variant={selected ? "solid" : "outline"}
                        bg={selected ? "#0F5E59" : "bg.panel"}
                        color={selected ? "#FFFFFF" : "fg"}
                        borderColor={selected ? "#0F5E59" : "#6B7280"}
                        _hover={selected ? { bg: "#0C4C48" } : { bg: "bg.subtle" }}
                        aria-pressed={selected}
                        onClick={() => setAssessment(item)}
                      >
                        #{item.id} · {item.target_role ?? "General"}
                        {item.result ? ` (${item.result.readiness_score}/100)` : ""}
                        {created ? ` · ${created}` : ""}
                      </Button>
                    );
                  })}
                </Flex>
              )}
            </Stack>
          </Box>
        ) : null}

        {assessment?.result ? (
          <Box
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="xl"
            p={{ base: 5, md: 7 }}
            boxShadow="xs"
            aria-labelledby="assessment-result-heading"
          >
            <Stack gap={6}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={3}>
                <Heading as="h2" id="assessment-result-heading" size="xl">
                  Assessment #{assessment.id} results
                </Heading>
                <EngineBadge engineUsed={assessment.engine_used} />
              </Flex>

              <Stack gap={3}>
                <Text fontSize="lg">{assessment.result.summary}</Text>
                <Flex gap={6} wrap="wrap" align="center">
                  <Text>
                    Estimated readiness:{" "}
                    <Text as="strong" fontFamily="mono" fontSize="lg">
                      {assessment.result.readiness_score} / 100
                    </Text>
                  </Text>
                  {assessment.target_role ? (
                    <Text color="fg.muted">
                      Target role: <strong>{assessment.target_role}</strong>
                    </Text>
                  ) : null}
                </Flex>
              </Stack>

              <SimpleGrid columns={{ base: 1, md: 2 }} gap={6}>
                <Stack gap={3}>
                  <Heading as="h3" size="md">
                    Detected skills
                  </Heading>
                  {assessment.result.skills.length ? (
                    <List.Root gap={2} pl={4}>
                      {withStableKeys(assessment.result.skills, (skill) => skill.name).map(
                        ({ key, item: skill }) => (
                          <List.Item key={key}>
                            <Text fontWeight="medium">
                              {skill.name} — {skill.level} ({skill.category})
                            </Text>
                            {skill.evidence ? (
                              <Text fontSize="sm" color="fg.muted">
                                Evidence: {skill.evidence}
                              </Text>
                            ) : null}
                          </List.Item>
                        ),
                      )}
                    </List.Root>
                  ) : (
                    <Text color="fg.muted">No known skills detected yet.</Text>
                  )}
                </Stack>

                <Stack gap={5}>
                  <Stack gap={2}>
                    <Heading as="h3" size="md">
                      Strengths
                    </Heading>
                    {assessment.result.strengths.length ? (
                      <List.Root gap={1} pl={4}>
                        {withStableKeys(assessment.result.strengths, (s) => s).map(
                          ({ key, item: strength }) => (
                            <List.Item key={key}>{strength}</List.Item>
                          ),
                        )}
                      </List.Root>
                    ) : (
                      <Text color="fg.muted">None highlighted yet.</Text>
                    )}
                  </Stack>

                  <Stack gap={2}>
                    <Heading as="h3" size="md">
                      Gaps to close
                    </Heading>
                    {assessment.result.gaps.length ? (
                      <List.Root gap={1} pl={4}>
                        {withStableKeys(assessment.result.gaps, (g) => g).map(
                          ({ key, item: gap }) => (
                            <List.Item key={key}>{gap}</List.Item>
                          ),
                        )}
                      </List.Root>
                    ) : (
                      <Text color="fg.muted">No major gaps flagged.</Text>
                    )}
                  </Stack>

                  <Stack gap={2}>
                    <Heading as="h3" size="md">
                      Recommended roles
                    </Heading>
                    {assessment.result.recommended_roles.length ? (
                      <List.Root gap={1} pl={4}>
                        {withStableKeys(assessment.result.recommended_roles, (r) => r).map(
                          ({ key, item: role }) => (
                            <List.Item key={key}>{role}</List.Item>
                          ),
                        )}
                      </List.Root>
                    ) : (
                      <Text color="fg.muted">Add more detail to surface role matches.</Text>
                    )}
                  </Stack>
                </Stack>
              </SimpleGrid>

              <Flex gap={5} wrap="wrap" pt={2} borderTopWidth="1px" borderColor="border.subtle">
                <Text>
                  Ready for the next step?{" "}
                  <Link asChild color="#9A3412" fontWeight="semibold" textDecoration="underline">
                    <RouterLink to="/learning-path">Generate your learning path</RouterLink>
                  </Link>
                </Text>
                <Link asChild color="#0F5E59" fontWeight="semibold" textDecoration="underline">
                  <RouterLink to="/market">Explore market insights</RouterLink>
                </Link>
              </Flex>
            </Stack>
          </Box>
        ) : null}
      </Stack>
    </Container>
  );
}
