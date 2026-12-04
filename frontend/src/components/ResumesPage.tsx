import {
  Badge,
  Box,
  Button,
  Container,
  Field,
  Flex,
  Heading,
  Input,
  List,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Resume, ResumeContent } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateLabel, formatDateTimeLabel, withStableKeys } from "../utils/format";
import EngineBadge from "./EngineBadge";

interface AlertState {
  message: string;
  nonce: number;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function renderEntryFields(entry: Record<string, string>) {
  return Object.entries(entry).map(([key, value]) => (
    <Text key={key} fontSize="sm" whiteSpace="pre-line" overflowWrap="anywhere">
      <strong>{key}:</strong> {value}
    </Text>
  ));
}

/**
 * Resume builder: draft structured resumes with AI or offline templates,
 * browse saved resumes, and edit title, headline, summary, and skills.
 */
export default function ResumesPage() {
  const { user } = useAuth();

  const [title, setTitle] = useState("My resume");
  const [targetRole, setTargetRole] = useState(user?.target_role ?? "");
  const [targetRoleTouched, setTargetRoleTouched] = useState(false);
  const [skillsInput, setSkillsInput] = useState("");
  const [experienceText, setExperienceText] = useState("");
  const [educationText, setEducationText] = useState("");
  const [projectsText, setProjectsText] = useState("");

  const [resumes, setResumes] = useState<Resume[]>([]);
  const [selected, setSelected] = useState<Resume | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [generateErrorState, setGenerateErrorState] = useState<AlertState | null>(null);
  const [generateRoleInvalid, setGenerateRoleInvalid] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [generating, setGenerating] = useState(false);

  const [editTitle, setEditTitle] = useState("");
  const [editHeadline, setEditHeadline] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [editSkills, setEditSkills] = useState("");
  const [saveErrorState, setSaveErrorState] = useState<AlertState | null>(null);
  const [invalidEditField, setInvalidEditField] = useState<"title" | "headline" | null>(null);
  const [editStatus, setEditStatus] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!targetRoleTouched && user?.target_role) {
      setTargetRole(user.target_role);
    }
  }, [user, targetRoleTouched]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoadingList(true);
    api
      .listResumes()
      .then((rows) => {
        if (cancelled) return;
        setResumes(rows);
        setSelected((current) => current ?? rows[0] ?? null);
      })
      .catch(() => {
        // Non-blocking: user can still generate a fresh resume.
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  function selectResume(resume: Resume) {
    setSelected(resume);
    setSaveErrorState(null);
    setInvalidEditField(null);
    setEditStatus("");
  }

  useEffect(() => {
    if (!selected) return;
    setEditTitle(selected.title);
    setEditHeadline(selected.content?.headline ?? "");
    setEditSummary(selected.content?.professional_summary ?? "");
    setEditSkills((selected.content?.skills ?? []).join(", "));
  }, [selected]);

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setGenerateErrorState(null);
    setGenerateRoleInvalid(false);

    const role = targetRole.trim();
    if (!role) {
      setGenerateRoleInvalid(true);
      setGenerateErrorState((prev) => ({
        message: "Please enter a target role for this resume.",
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      return;
    }

    setGenerating(true);
    setStatusMessage("Drafting your resume…");
    try {
      const drafted = await api.generateResume({
        title: title.trim() || "My resume",
        target_role: role,
        skills: parseCommaList(skillsInput),
        experience_text: experienceText,
        education_text: educationText,
        projects_text: projectsText,
      });
      setResumes((prev) => [drafted, ...prev.filter((item) => item.id !== drafted.id)]);
      selectResume(drafted);
      setStatusMessage(`Resume #${drafted.id} (${drafted.title}) drafted.`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to draft resume.";
      setGenerateErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
      setStatusMessage("");
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaveErrorState(null);
    setInvalidEditField(null);
    setEditStatus("");

    const trimmedTitle = editTitle.trim();
    if (!trimmedTitle) {
      setInvalidEditField("title");
      setSaveErrorState((prev) => ({
        message: "Resume title cannot be empty.",
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      return;
    }

    const trimmedHeadline = editHeadline.trim();
    if (!trimmedHeadline) {
      setInvalidEditField("headline");
      setSaveErrorState((prev) => ({
        message: "Headline cannot be empty.",
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      return;
    }

    const baseContent: ResumeContent = selected.content ?? {
      headline: trimmedHeadline,
      professional_summary: "",
      skills: [],
      experience: [],
      education: [],
      projects: [],
    };

    const updatedContent: ResumeContent = {
      ...baseContent,
      headline: trimmedHeadline,
      professional_summary: editSummary.trim(),
      skills: parseCommaList(editSkills),
    };

    setSaving(true);
    try {
      const updated = await api.updateResume(selected.id, {
        title: trimmedTitle,
        content: updatedContent,
      });
      setResumes((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setSelected(updated);
      setEditStatus("Resume saved.");
    } catch (cause) {
      setEditStatus("");
      const message = cause instanceof Error ? cause.message : "Unable to save resume changes.";
      setSaveErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Container maxW="5xl" px={0}>
      <Stack gap={8}>
        <Stack gap={2}>
          <Heading as="h1" size="2xl">
            Resume builder
          </Heading>
          <Text color="fg.muted" maxW="3xl">
            Draft a structured resume tailored to your target role, then refine the headline,
            summary, and skills list.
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
              Draft a new resume
            </Heading>

            {generateErrorState ? (
              <Box
                key={generateErrorState.nonce}
                role="alert"
                bg="#FEF2F2"
                borderWidth="1px"
                borderColor="#FCA5A5"
                borderRadius="md"
                p={3}
              >
                <Text color="fg.error" fontWeight="semibold">
                  {generateErrorState.message}
                </Text>
              </Box>
            ) : null}

            <form onSubmit={handleGenerate} noValidate>
              <Stack gap={4}>
                <SimpleGrid columns={{ base: 1, md: 2 }} gap={4}>
                  <Field.Root id="resume-title">
                    <Field.Label>Resume title</Field.Label>
                    <Input
                      type="text"
                      name="title"
                      maxLength={200}
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      disabled={generating}
                    />
                  </Field.Root>

                  <Field.Root id="resume-target-role" required invalid={generateRoleInvalid}>
                    <Field.Label>
                      Target role <Field.RequiredIndicator />
                    </Field.Label>
                    <Input
                      type="text"
                      name="target-role"
                      maxLength={120}
                      placeholder="e.g. Backend Developer"
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={targetRole}
                      onChange={(event) => {
                        setTargetRoleTouched(true);
                        setTargetRole(event.target.value);
                        if (generateRoleInvalid) setGenerateRoleInvalid(false);
                      }}
                      disabled={generating}
                    />
                  </Field.Root>
                </SimpleGrid>

                <Field.Root id="resume-skills">
                  <Field.Label>Skills (comma-separated)</Field.Label>
                  <Input
                    type="text"
                    name="skills"
                    maxLength={2500}
                    placeholder="e.g. Python, FastAPI, SQL, Docker"
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={skillsInput}
                    onChange={(event) => setSkillsInput(event.target.value)}
                    disabled={generating}
                  />
                </Field.Root>

                <Field.Root id="resume-experience">
                  <Field.Label>Experience notes</Field.Label>
                  <Textarea
                    name="experience"
                    rows={3}
                    maxLength={8000}
                    placeholder="Worked on REST APIs and automated reporting scripts..."
                    bg="bg.panel"
                    borderColor="#6B7280"
                    value={experienceText}
                    onChange={(event) => setExperienceText(event.target.value)}
                    disabled={generating}
                  />
                </Field.Root>

                <SimpleGrid columns={{ base: 1, md: 2 }} gap={4}>
                  <Field.Root id="resume-education">
                    <Field.Label>Education notes</Field.Label>
                    <Textarea
                      name="education"
                      rows={3}
                      maxLength={2000}
                      placeholder="B.Tech Computer Science, 2025"
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={educationText}
                      onChange={(event) => setEducationText(event.target.value)}
                      disabled={generating}
                    />
                  </Field.Root>

                  <Field.Root id="resume-projects">
                    <Field.Label>Projects notes</Field.Label>
                    <Textarea
                      name="projects"
                      rows={3}
                      maxLength={4000}
                      placeholder="Built an inventory dashboard in Python and React"
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={projectsText}
                      onChange={(event) => setProjectsText(event.target.value)}
                      disabled={generating}
                    />
                  </Field.Root>
                </SimpleGrid>

                <div>
                  <Button
                    type="submit"
                    bg="brand.solid"
                    color="brand.contrast"
                    _hover={{ bg: "brand.fg" }}
                    _active={{ bg: "brand.700" }}
                    size="lg"
                    loading={generating}
                    loadingText="Drafting…"
                  >
                    Draft resume
                  </Button>
                </div>
              </Stack>
            </form>

            <Text aria-live="polite" fontSize="sm" color="fg.muted" minH="1.25rem">
              {statusMessage}
            </Text>
          </Stack>
        </Box>

        {resumes.length > 0 || loadingList ? (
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
                Saved resumes
              </Heading>
              {loadingList ? (
                <Text fontSize="sm" color="fg.muted">
                  Loading saved resumes…
                </Text>
              ) : (
                <Flex gap={3} wrap="wrap" role="group" aria-label="Saved resumes">
                  {resumes.map((item) => {
                    const isSelected = selected?.id === item.id;
                    const updated = formatDateLabel(item.updated_at);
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
                        variant={isSelected ? "solid" : "outline"}
                        bg={isSelected ? "forest.solid" : "bg.panel"}
                        color={isSelected ? "forest.contrast" : "fg"}
                        borderColor={isSelected ? "forest.solid" : "#6B7280"}
                        _hover={isSelected ? { bg: "forest.fg" } : { bg: "bg.subtle" }}
                        aria-pressed={isSelected}
                        disabled={saving}
                        onClick={() => selectResume(item)}
                      >
                        {item.title}
                        {item.target_role ? ` · ${item.target_role}` : ""}
                        {updated ? ` · ${updated}` : ""}
                      </Button>
                    );
                  })}
                </Flex>
              )}
            </Stack>
          </Box>
        ) : null}

        {selected ? (
          <Box
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="xl"
            p={{ base: 5, md: 7 }}
            boxShadow="xs"
            aria-labelledby="selected-resume-heading"
          >
            <Stack gap={6} minW={0}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={3}>
                <Stack gap={1} minW={0}>
                  <Heading as="h2" id="selected-resume-heading" size="xl" overflowWrap="anywhere">
                    {selected.title}
                  </Heading>
                  <Flex gap={4} wrap="wrap" fontSize="sm" color="fg.muted">
                    {selected.target_role ? (
                      <Text overflowWrap="anywhere">
                        Role: <strong>{selected.target_role}</strong>
                      </Text>
                    ) : null}
                    {formatDateTimeLabel(selected.created_at) ? (
                      <Text>Created: {formatDateTimeLabel(selected.created_at)}</Text>
                    ) : null}
                    {formatDateTimeLabel(selected.updated_at) ? (
                      <Text>Updated: {formatDateTimeLabel(selected.updated_at)}</Text>
                    ) : null}
                  </Flex>
                </Stack>
                <EngineBadge engineUsed={selected.engine_used} />
              </Flex>

              {selected.content ? (
                <Stack gap={5} minW={0}>
                  <Stack gap={1.5} minW={0}>
                    <Text fontWeight="semibold" fontSize="lg" color="fg" overflowWrap="anywhere">
                      {selected.content.headline}
                    </Text>
                    {selected.content.professional_summary ? (
                      <Text color="fg.muted" whiteSpace="pre-line" overflowWrap="anywhere">
                        {selected.content.professional_summary}
                      </Text>
                    ) : null}
                  </Stack>

                  {selected.content.skills.length ? (
                    <Stack gap={2} minW={0}>
                      <Heading as="h3" size="md">
                        Skills snapshot
                      </Heading>
                      <Flex gap={2} wrap="wrap">
                        {withStableKeys(selected.content.skills, (s) => s).map(
                          ({ key, item: skill }) => (
                            <Badge
                              key={key}
                              bg="bg.subtle"
                              color="fg"
                              borderWidth="1px"
                              borderColor="border.emphasized"
                              px={2.5}
                              py={1}
                              textTransform="none"
                              maxW="full"
                              whiteSpace="normal"
                              overflowWrap="anywhere"
                            >
                              {skill}
                            </Badge>
                          ),
                        )}
                      </Flex>
                    </Stack>
                  ) : null}

                  {selected.content.experience.length ? (
                    <Stack gap={2} minW={0}>
                      <Heading as="h3" size="md">
                        Experience
                      </Heading>
                      <List.Root gap={3} pl={4}>
                        {withStableKeys(selected.content.experience, (e) => e.title ?? "exp").map(
                          ({ key, item: entry }) => (
                            <List.Item key={key} minW={0} overflowWrap="anywhere">
                              <Stack gap={1} minW={0}>
                                {renderEntryFields(entry)}
                              </Stack>
                            </List.Item>
                          ),
                        )}
                      </List.Root>
                    </Stack>
                  ) : null}

                  {selected.content.education.length ? (
                    <Stack gap={2} minW={0}>
                      <Heading as="h3" size="md">
                        Education
                      </Heading>
                      <List.Root gap={3} pl={4}>
                        {withStableKeys(
                          selected.content.education,
                          (e) => e.institution ?? "edu",
                        ).map(({ key, item: entry }) => (
                          <List.Item key={key} minW={0} overflowWrap="anywhere">
                            <Stack gap={1} minW={0}>
                              {renderEntryFields(entry)}
                            </Stack>
                          </List.Item>
                        ))}
                      </List.Root>
                    </Stack>
                  ) : null}

                  {selected.content.projects.length ? (
                    <Stack gap={2} minW={0}>
                      <Heading as="h3" size="md">
                        Projects
                      </Heading>
                      <List.Root gap={3} pl={4}>
                        {withStableKeys(selected.content.projects, (e) => e.name ?? "proj").map(
                          ({ key, item: entry }) => (
                            <List.Item key={key} minW={0} overflowWrap="anywhere">
                              <Stack gap={1} minW={0}>
                                {renderEntryFields(entry)}
                              </Stack>
                            </List.Item>
                          ),
                        )}
                      </List.Root>
                    </Stack>
                  ) : null}
                </Stack>
              ) : null}

              <Box pt={4} borderTopWidth="1px" borderColor="border.subtle">
                <Stack gap={4}>
                  <Heading as="h3" size="md">
                    Edit resume details
                  </Heading>

                  {saveErrorState ? (
                    <Box
                      key={saveErrorState.nonce}
                      role="alert"
                      bg="#FEF2F2"
                      borderWidth="1px"
                      borderColor="#FCA5A5"
                      borderRadius="md"
                      p={3}
                    >
                      <Text color="fg.error" fontWeight="semibold">
                        {saveErrorState.message}
                      </Text>
                    </Box>
                  ) : null}

                  <Box
                    role="status"
                    aria-live="polite"
                    bg={editStatus ? "forest.subtle" : undefined}
                    borderWidth={editStatus ? "1px" : 0}
                    borderColor={editStatus ? "forest.emphasized" : undefined}
                    borderRadius="md"
                    p={editStatus ? 3 : 0}
                  >
                    {editStatus ? (
                      <Text color="fg.success" fontWeight="semibold">
                        {editStatus}
                      </Text>
                    ) : null}
                  </Box>

                  <form onSubmit={handleSaveEdit} noValidate>
                    <Stack gap={4}>
                      <SimpleGrid columns={{ base: 1, md: 2 }} gap={4}>
                        <Field.Root
                          id="edit-resume-title"
                          required
                          invalid={invalidEditField === "title"}
                        >
                          <Field.Label>
                            Edit title <Field.RequiredIndicator />
                          </Field.Label>
                          <Input
                            type="text"
                            name="edit-title"
                            maxLength={200}
                            bg="bg.panel"
                            borderColor="#6B7280"
                            value={editTitle}
                            onChange={(event) => {
                              setEditTitle(event.target.value);
                              if (invalidEditField === "title") setInvalidEditField(null);
                              if (editStatus) setEditStatus("");
                            }}
                            disabled={saving}
                          />
                        </Field.Root>

                        <Field.Root
                          id="edit-resume-headline"
                          required
                          invalid={invalidEditField === "headline"}
                        >
                          <Field.Label>
                            Headline <Field.RequiredIndicator />
                          </Field.Label>
                          <Input
                            type="text"
                            name="edit-headline"
                            maxLength={300}
                            bg="bg.panel"
                            borderColor="#6B7280"
                            value={editHeadline}
                            onChange={(event) => {
                              setEditHeadline(event.target.value);
                              if (invalidEditField === "headline") setInvalidEditField(null);
                              if (editStatus) setEditStatus("");
                            }}
                            disabled={saving}
                          />
                        </Field.Root>
                      </SimpleGrid>

                      <Field.Root id="edit-resume-summary">
                        <Field.Label>Professional summary</Field.Label>
                        <Textarea
                          name="edit-summary"
                          rows={4}
                          maxLength={4000}
                          bg="bg.panel"
                          borderColor="#6B7280"
                          value={editSummary}
                          onChange={(event) => {
                            setEditSummary(event.target.value);
                            if (editStatus) setEditStatus("");
                          }}
                          disabled={saving}
                        />
                      </Field.Root>

                      <Field.Root id="edit-resume-skills">
                        <Field.Label>Edit skills (comma-separated)</Field.Label>
                        <Input
                          type="text"
                          name="edit-skills"
                          maxLength={5100}
                          bg="bg.panel"
                          borderColor="#6B7280"
                          value={editSkills}
                          onChange={(event) => {
                            setEditSkills(event.target.value);
                            if (editStatus) setEditStatus("");
                          }}
                          disabled={saving}
                        />
                      </Field.Root>

                      <div>
                        <Button
                          type="submit"
                          bg="forest.solid"
                          color="forest.contrast"
                          _hover={{ bg: "forest.fg" }}
                          loading={saving}
                          loadingText="Saving…"
                        >
                          Save resume
                        </Button>
                      </div>
                    </Stack>
                  </form>
                </Stack>
              </Box>
            </Stack>
          </Box>
        ) : null}
      </Stack>
    </Container>
  );
}
