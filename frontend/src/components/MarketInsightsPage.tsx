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
} from "@chakra-ui/react";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { ApiError, api } from "../api/client";
import type { MarketInsightsRead } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { formatDateTimeLabel, withStableKeys } from "../utils/format";
import EngineBadge from "./EngineBadge";

interface AlertState {
  message: string;
  nonce: number;
}

/**
 * Market insights page: inspect demand level, illustrative INR salary range, growth
 * outlook, top/trending skills, employers, certifications, and advice for a role.
 */
export default function MarketInsightsPage() {
  const { user } = useAuth();
  const [role, setRole] = useState(user?.target_role ?? "");
  const [roleTouched, setRoleTouched] = useState(false);
  const [data, setData] = useState<MarketInsightsRead | null>(null);
  const [errorState, setErrorState] = useState<AlertState | null>(null);
  const [roleInvalid, setRoleInvalid] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [activeAction, setActiveAction] = useState<"fetch" | "refresh" | null>(null);

  const fetching = activeAction === "fetch";
  const refreshing = activeAction === "refresh";
  const busy = activeAction !== null;

  useEffect(() => {
    if (!roleTouched && user?.target_role) {
      setRole(user.target_role);
    }
  }, [user, roleTouched]);

  function showError(message: string) {
    setErrorState((prev) => ({ message, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  async function fetchInsights(refresh: boolean) {
    setErrorState(null);
    setRoleInvalid(false);
    const trimmed = role.trim();
    if (trimmed.length < 2) {
      setRoleInvalid(true);
      showError("Please enter a role name of at least 2 characters.");
      return;
    }

    setActiveAction(refresh ? "refresh" : "fetch");
    setStatusMessage(
      refresh ? `Refreshing market analysis for ${trimmed}…` : `Loading insights for ${trimmed}…`,
    );
    try {
      const response = await api.getMarketInsights(trimmed, refresh);
      setData(response);
      setStatusMessage(
        `Loaded ${response.insights.role} insights (${response.insights.demand_level} demand).`,
      );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 429) {
        showError(
          cause.message ||
            "Rate limit or hourly refresh budget reached. Please wait a moment and try again.",
        );
      } else {
        showError(cause instanceof Error ? cause.message : "Unable to load market insights.");
      }
      setStatusMessage("");
    } finally {
      setActiveAction(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void fetchInsights(false);
  }

  const refreshedLabel = data ? formatDateTimeLabel(data.refreshed_at) : null;

  return (
    <Container maxW="5xl" px={0}>
      <Stack gap={8}>
        <Stack gap={2}>
          <Heading as="h1" size="2xl">
            Market insights
          </Heading>
          <Text color="fg.muted" maxW="3xl">
            Explore hiring demand, illustrative Indian salary ranges, high-value skills, and
            employer patterns for your target role.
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
              Explore role demand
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

            <Box role="search">
              <form onSubmit={handleSubmit} noValidate>
                <Flex gap={4} wrap="wrap" align="flex-end">
                  <Field.Root
                    id="market-role"
                    required
                    invalid={roleInvalid}
                    maxW={{ base: "full", md: "sm" }}
                  >
                    <Field.Label>
                      Target role <Field.RequiredIndicator />
                    </Field.Label>
                    <Input
                      type="text"
                      name="role"
                      maxLength={120}
                      placeholder="e.g. Data Analyst, Backend Developer"
                      bg="bg.panel"
                      borderColor="#6B7280"
                      value={role}
                      onChange={(event) => {
                        setRoleTouched(true);
                        setRole(event.target.value);
                        if (roleInvalid) setRoleInvalid(false);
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
                    loading={fetching}
                    loadingText="Loading…"
                    disabled={refreshing}
                  >
                    Get insights
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    borderColor="#6B7280"
                    color="fg"
                    bg="bg.panel"
                    _hover={{ bg: "bg.subtle" }}
                    loading={refreshing}
                    loadingText="Refreshing…"
                    disabled={fetching}
                    onClick={() => void fetchInsights(true)}
                  >
                    Refresh analysis
                  </Button>
                </Flex>
              </form>
            </Box>

            <Text aria-live="polite" fontSize="sm" color="fg.muted" minH="1.25rem">
              {statusMessage}
            </Text>
          </Stack>
        </Box>

        {data ? (
          <Box
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="xl"
            p={{ base: 5, md: 7 }}
            boxShadow="xs"
            aria-labelledby="market-role-heading"
          >
            <Stack gap={6} minW={0}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={3}>
                <Stack gap={1} minW={0}>
                  <Heading as="h2" id="market-role-heading" size="xl" overflowWrap="anywhere">
                    {data.insights.role}
                  </Heading>
                  {refreshedLabel ? (
                    <Text fontSize="sm" color="fg.muted">
                      Refreshed: {refreshedLabel}
                    </Text>
                  ) : null}
                </Stack>

                <Flex gap={2} wrap="wrap" align="center">
                  <Badge
                    px={2.5}
                    py={1}
                    borderRadius="md"
                    fontSize="xs"
                    fontWeight="bold"
                    textTransform="none"
                    bg="forest.solid"
                    color="forest.contrast"
                  >
                    Demand: {data.insights.demand_level}
                  </Badge>
                  <Badge
                    px={2.5}
                    py={1}
                    borderRadius="md"
                    fontSize="xs"
                    fontWeight="bold"
                    textTransform="none"
                    bg="bg.subtle"
                    color="fg"
                    borderWidth="1px"
                    borderColor="border.emphasized"
                  >
                    {data.cached ? "Cached report" : "Fresh analysis"}
                  </Badge>
                  <EngineBadge engineUsed={data.engine_used} modelUsed={data.model_used} />
                </Flex>
              </Flex>

              <SimpleGrid columns={{ base: 1, md: 2 }} gap={4}>
                <Box
                  bg="bg.subtle"
                  borderWidth="1px"
                  borderColor="border.subtle"
                  borderRadius="lg"
                  p={4}
                  minW={0}
                >
                  <Text fontSize="xs" fontWeight="bold" color="fg.muted" textTransform="uppercase">
                    Illustrative salary range (INR)
                  </Text>
                  <Text
                    fontFamily="mono"
                    fontSize="xl"
                    fontWeight="bold"
                    mt={1}
                    overflowWrap="anywhere"
                  >
                    {data.insights.median_salary_range_inr}
                  </Text>
                </Box>

                <Box
                  bg="bg.subtle"
                  borderWidth="1px"
                  borderColor="border.subtle"
                  borderRadius="lg"
                  p={4}
                  minW={0}
                >
                  <Text fontSize="xs" fontWeight="bold" color="fg.muted" textTransform="uppercase">
                    Growth outlook
                  </Text>
                  <Text mt={1} overflowWrap="anywhere">
                    {data.insights.growth_outlook}
                  </Text>
                </Box>
              </SimpleGrid>

              <SimpleGrid columns={{ base: 1, md: 2 }} gap={6}>
                <Stack gap={2} minW={0}>
                  <Heading as="h3" size="md">
                    Top skills
                  </Heading>
                  {data.insights.top_skills.length ? (
                    <List.Root gap={1} pl={4}>
                      {withStableKeys(data.insights.top_skills, (s) => s).map(
                        ({ key, item: skill }) => (
                          <List.Item key={key} minW={0} overflowWrap="anywhere">
                            {skill}
                          </List.Item>
                        ),
                      )}
                    </List.Root>
                  ) : (
                    <Text fontSize="sm" color="fg.muted">
                      None listed.
                    </Text>
                  )}
                </Stack>

                <Stack gap={2} minW={0}>
                  <Heading as="h3" size="md">
                    Trending skills
                  </Heading>
                  {data.insights.trending_skills.length ? (
                    <List.Root gap={1} pl={4}>
                      {withStableKeys(data.insights.trending_skills, (s) => s).map(
                        ({ key, item: skill }) => (
                          <List.Item key={key} minW={0} overflowWrap="anywhere">
                            {skill}
                          </List.Item>
                        ),
                      )}
                    </List.Root>
                  ) : (
                    <Text fontSize="sm" color="fg.muted">
                      None listed.
                    </Text>
                  )}
                </Stack>

                <Stack gap={2} minW={0}>
                  <Heading as="h3" size="md">
                    Typical employers
                  </Heading>
                  {data.insights.typical_employers.length ? (
                    <List.Root gap={1} pl={4}>
                      {withStableKeys(data.insights.typical_employers, (e) => e).map(
                        ({ key, item: employer }) => (
                          <List.Item key={key} minW={0} overflowWrap="anywhere">
                            {employer}
                          </List.Item>
                        ),
                      )}
                    </List.Root>
                  ) : (
                    <Text fontSize="sm" color="fg.muted">
                      None listed.
                    </Text>
                  )}
                </Stack>

                <Stack gap={2} minW={0}>
                  <Heading as="h3" size="md">
                    Recommended certifications
                  </Heading>
                  {data.insights.recommended_certifications.length ? (
                    <List.Root gap={1} pl={4}>
                      {withStableKeys(data.insights.recommended_certifications, (c) => c).map(
                        ({ key, item: cert }) => (
                          <List.Item key={key} minW={0} overflowWrap="anywhere">
                            {cert}
                          </List.Item>
                        ),
                      )}
                    </List.Root>
                  ) : (
                    <Text fontSize="sm" color="fg.muted">
                      None listed.
                    </Text>
                  )}
                </Stack>
              </SimpleGrid>

              {data.insights.advice.length ? (
                <Stack gap={2} pt={2} borderTopWidth="1px" borderColor="border.subtle" minW={0}>
                  <Heading as="h3" size="md">
                    Practical advice
                  </Heading>
                  <List.Root gap={1} pl={4}>
                    {withStableKeys(data.insights.advice, (a) => a).map(({ key, item: tip }) => (
                      <List.Item key={key} minW={0} overflowWrap="anywhere">
                        {tip}
                      </List.Item>
                    ))}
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
