import { Center, Spinner, Text, VStack } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";

/**
 * Gate for authenticated routes. While the session is bootstrapping we show a
 * labelled spinner instead of bouncing the user to /login prematurely.
 */
export default function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return (
      <Center py={16}>
        <VStack gap={3} role="status">
          <Spinner size="lg" color="brand.solid" />
          <Text color="fg.muted">Checking your session…</Text>
        </VStack>
      </Center>
    );
  }

  if (!user) {
    const from = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }

  return <>{children}</>;
}
