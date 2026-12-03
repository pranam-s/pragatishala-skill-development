import { Badge } from "@chakra-ui/react";
import { formatEngineLabel } from "../utils/format";

interface EngineBadgeProps {
  engineUsed: string;
  modelUsed?: string | null;
}

/**
 * High-contrast indicator showing whether results came from the offline
 * rule-based engine or a configured LLM provider.
 */
export default function EngineBadge({ engineUsed, modelUsed }: EngineBadgeProps) {
  const isOffline = engineUsed === "rule_based";
  const label = formatEngineLabel(engineUsed);
  const suffix = modelUsed ? ` (${modelUsed})` : "";

  return (
    <Badge
      px={2.5}
      py={1}
      borderRadius="md"
      fontSize="xs"
      fontWeight="bold"
      letterSpacing="0.01em"
      textTransform="none"
      bg={isOffline ? "#FEF3C7" : "#ECF7F5"}
      color={isOffline ? "#92400E" : "#0F5E59"}
      borderWidth="1px"
      borderColor={isOffline ? "#D97706" : "#0F5E59"}
    >
      Engine: {label}
      {suffix}
    </Badge>
  );
}
