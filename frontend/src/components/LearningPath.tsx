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
  NativeSelect,
  Stack,
  Text,
} from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { ApiError, api } from "../api/client";
import type { Assessment, LearningPath } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateLabel, safeHttpUrl, withStableKeys } from "../utils/format";
import EngineBadge from "./EngineBadge";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Learning path: generates a personalized roadmap from an owned assessment and
 * displays saved roadmaps as ordered, screen-reader friendly lists.
 */
export default function LearningPathPage() {
  const { user } = useAuth();
  const [path, setPath] = useState<LearningPath | null>(null);
  const [savedPaths, setSavedPaths] = useState<LearningPath[]>([]);
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [selectedAssessmentId, setSelectedAssessmentId] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [missingAssessment, setMissingAssessment] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    Promise.allSettled([api.listLearningPaths(), api.listAssessments()]).then(
      ([pathsOutcome, assessmentsOutcome]) => {
        if (cancelled) return;
        if (pathsOutcome.status === "fulfilled") {
          setSavedPaths(pathsOutcome.value);
          setPath((current) => current ?? pathsOutcome.value[0] ?? null);
        }
        if (assessmentsOutcome.status === "fulfilled") {
          setAssessments(assessmentsOutcome.value);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user]);

  async function handleGenerate() {
    setErrorState(null);
    setMissingAssessment(false);
    setBusy(true);
    setStatusMessage("Generating your learning path…");
    try {
      const assessmentId = selectedAssessmentId ? Number(selectedAssessmentId) : null;
      const trimmedRole = targetRole.trim();
      const generated = trimmedRole
        ? await api.generateLearningPath(assessmentId, trimmedRole)
        : await api.generateLearningPath(assessmentId);
      setPath(generated);
      setSavedPaths((prev) => [generated, ...prev.filter((item) => item.id !== generated.id)]);
      const count = generated.content?.modules.length ?? 0;
      const hours = generated.content?.total_estimated_hours ?? 0;
      setStatusMessage(`Learning path ready: ${count} modules, ${hours} estimated hours.`);
    } catch (cause) {
      let message: string;
      if (cause instanceof ApiError && cause.status === 404) {
        setMissingAssessment(true);
        message = "No assessment found yet — run a skill assessment first.";
      } else {
        message = cause instanceof Error ? cause.message : "Unable to generate a learning path.";
      }
      setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
      setStatusMessage("");
    } finally {
      setBusy(false);
    }
  }

  const content = path?.content;

  return (
    <Container maxW="5xl" px={0}>
      <Stack gap={8}>
        <Stack gap={2}>
          <Heading as="h1" size="2xl">
            Your learning path
          </Heading>
          <Text color="fg.muted" maxW="3xl">
            Build an ordered roadmap from your skill assessment — foundational modules first, with
            concrete milestones you can show to employers.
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
              Generate a roadmap
            </Heading>

            {errorState ? (
              <Stack
                key={errorState.nonce}
                gap={2}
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
                {missingAssessment ? (
                  <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
                    <RouterLink to="/assessment">Go to skill assessment</RouterLink>
                  </Link>
                ) : null}
              </Stack>
            ) : null}

            <Flex gap={4} wrap="wrap" align="flex-end">
              {assessments.length > 0 ? (
                <Field.Root id="learning-path-assessment" maxW={{ base: "full", md: "xs" }}>
                  <Field.Label>Source assessment</Field.Label>
                  <NativeSelect.Root disabled={busy}>
                    <NativeSelect.Field
                      name="assessment-id"
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={selectedAssessmentId}
                      onChange={(event) => setSelectedAssessmentId(event.target.value)}
                    >
                      <option value="">Latest assessment</option>
                      {assessments.map((item) => (
                        <option key={item.id} value={String(item.id)}>
                          #{item.id} · {item.target_role ?? "General"}
                          {item.result ? ` (${item.result.readiness_score}/100)` : ""}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </Field.Root>
              ) : null}

              <Field.Root id="learning-path-role" maxW={{ base: "full", md: "xs" }}>
                <Field.Label>Target role override (optional)</Field.Label>
                <Input
                  type="text"
                  name="target-role"
                  maxLength={120}
                  placeholder="e.g. Backend Developer"
                  bg="bg.panel"
                  borderColor="#6B7280"
                  value={targetRole}
                  onChange={(event) => setTargetRole(event.target.value)}
                  disabled={busy}
                />
              </Field.Root>

              <Button
                type="button"
                bg="brand.solid"
                color="brand.contrast"
                _hover={{ bg: "brand.fg" }}
                _active={{ bg: "brand.700" }}
                size="lg"
                onClick={handleGenerate}
                loading={busy}
                loadingText="Generating…"
              >
                {path ? "Regenerate my path" : "Generate my learning path"}
              </Button>
            </Flex>

            <Text aria-live="polite" fontSize="sm" color="fg.muted" minH="1.25rem">
              {statusMessage}
            </Text>
          </Stack>
        </Box>

        {savedPaths.length > 0 ? (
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
                Saved learning paths
              </Heading>
              <Flex gap={3} wrap="wrap" role="group" aria-label="Saved learning paths">
                {savedPaths.map((item) => {
                  const selected = path?.id === item.id;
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
                      minW={0}
                      overflowWrap="anywhere"
                      variant={selected ? "solid" : "outline"}
                      bg={selected ? "forest.solid" : "bg.panel"}
                      color={selected ? "forest.contrast" : "fg"}
                      borderColor={selected ? "forest.solid" : "#6B7280"}
                      _hover={selected ? { bg: "forest.fg" } : { bg: "bg.subtle" }}
                      aria-pressed={selected}
                      onClick={() => setPath(item)}
                    >
                      #{item.id} · {item.target_role ?? "General"}
                      {created ? ` · ${created}` : ""}
                    </Button>
                  );
                })}
              </Flex>
            </Stack>
          </Box>
        ) : null}

        {path && content ? (
          <Box
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="xl"
            p={{ base: 5, md: 7 }}
            boxShadow="xs"
            aria-labelledby="path-headline"
          >
            <Stack gap={6} minW={0}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={3}>
                <Heading as="h2" size="xl" id="path-headline" overflowWrap="anywhere">
                  {content.headline}
                </Heading>
                <EngineBadge engineUsed={path.engine_used} />
              </Flex>

              <Flex gap={6} wrap="wrap">
                {content.target_role ? (
                  <Text overflowWrap="anywhere">
                    Target role: <strong>{content.target_role}</strong>
                  </Text>
                ) : null}
                <Text>
                  About <strong>{content.total_estimated_hours} hours</strong> across{" "}
                  {content.modules.length} module{content.modules.length === 1 ? "" : "s"}.
                </Text>
              </Flex>

              <Stack as="ol" role="list" gap={5} pl={0} listStyleType="none" m={0}>
                {withStableKeys(content.modules, (m) => m.title).map(
                  ({ key: moduleKey, item: module }, index) => (
                    <Stack
                      as="li"
                      key={moduleKey}
                      gap={2}
                      pt={4}
                      borderTopWidth="1px"
                      borderColor="border.subtle"
                      minW={0}
                      aria-labelledby={`module-${index}-title`}
                    >
                      <Heading
                        as="h3"
                        size="md"
                        id={`module-${index}-title`}
                        overflowWrap="anywhere"
                      >
                        {index + 1}. {module.title}
                      </Heading>
                      <Text overflowWrap="anywhere">{module.description}</Text>
                      <Flex gap={4} wrap="wrap" fontSize="sm" color="fg.muted">
                        <Text>Estimated hours: {module.estimated_hours}</Text>
                        {module.skills_covered.length ? (
                          <Text overflowWrap="anywhere">
                            Skills covered: {module.skills_covered.join(", ")}
                          </Text>
                        ) : null}
                      </Flex>
                      <Text fontSize="sm" overflowWrap="anywhere">
                        <strong>Milestone:</strong> {module.milestone}
                      </Text>
                      {module.resources.length ? (
                        <List.Root gap={1} pl={4} mt={1}>
                          {withStableKeys(module.resources, (r) => r).map(
                            ({ key: resKey, item: resource }) => {
                              const safeUrl = safeHttpUrl(resource);
                              return (
                                <List.Item key={resKey} minW={0} overflowWrap="anywhere">
                                  {safeUrl ? (
                                    <Link
                                      href={safeUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      color="brand.fg"
                                      textDecoration="underline"
                                      overflowWrap="anywhere"
                                    >
                                      {resource}
                                    </Link>
                                  ) : (
                                    <Text as="span" overflowWrap="anywhere">
                                      {resource}
                                    </Text>
                                  )}
                                </List.Item>
                              );
                            },
                          )}
                        </List.Root>
                      ) : null}
                    </Stack>
                  ),
                )}
              </Stack>

              {content.next_steps.length ? (
                <Stack gap={2} pt={2} borderTopWidth="1px" borderColor="border.subtle" minW={0}>
                  <Heading as="h3" size="md">
                    Next steps
                  </Heading>
                  <List.Root gap={1} pl={4}>
                    {withStableKeys(content.next_steps, (s) => s).map(
                      ({ key: stepKey, item: step }) => (
                        <List.Item key={stepKey} minW={0} overflowWrap="anywhere">
                          {step}
                        </List.Item>
                      ),
                    )}
                  </List.Root>
                </Stack>
              ) : null}
            </Stack>
          </Box>
        ) : null}
      </Stack>
    </Container>
  );
}
