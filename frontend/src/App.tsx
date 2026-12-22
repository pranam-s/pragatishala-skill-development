import { Box, Button, Container, Flex, Heading, Link, List, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { Navigate, Route, Link as RouterLink, Routes, useLocation } from "react-router";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import ActivityStatus from "./components/ActivityStatus";
import Footer from "./components/Footer";
import ForgotPasswordPage from "./components/ForgotPasswordPage";
import LearningPath from "./components/LearningPath";
import LoginPage from "./components/LoginPage";
import MarketInsightsPage from "./components/MarketInsightsPage";
import Navbar from "./components/Navbar";
import ProfilePage from "./components/ProfilePage";
import ProtectedRoute, { SessionCheckSpinner } from "./components/ProtectedRoute";
import RegistrationPage from "./components/RegistrationPage";
import ResetPasswordPage from "./components/ResetPasswordPage";
import ResumesPage from "./components/ResumesPage";
import RouteTitle from "./components/RouteTitle";
import SkillAssessment from "./components/SkillAssessment";
import VerifyEmailPage from "./components/VerifyEmailPage";
import { resolveSafeRedirect } from "./utils/navigation";

/** Public landing page for signed-out visitors. */
function HomePage() {
  return (
    <Container maxW="4xl" px={0}>
      <Stack gap={8} py={{ base: 4, md: 10 }}>
        <Stack gap={4}>
          <Text
            fontSize="xs"
            fontWeight="bold"
            textTransform="uppercase"
            letterSpacing="0.08em"
            color="forest.solid"
          >
            Skill intelligence for Indian learners
          </Text>
          <Heading as="h1" size="3xl" lineHeight="1.15">
            PragatiShala
          </Heading>
          <Text fontSize="xl" color="fg.muted" maxW="2xl">
            AI-powered skill assessments, grounded market insight, resume drafting, and personalized
            learning paths — built for clarity from day one.
          </Text>
          <Flex gap={4} wrap="wrap" align="center" pt={2}>
            <Button
              asChild
              bg="brand.solid"
              color="brand.contrast"
              _hover={{ bg: "brand.fg" }}
              _active={{ bg: "brand.700" }}
              size="lg"
            >
              <RouterLink to="/register">Create your free account to get started</RouterLink>
            </Button>
            <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
              <RouterLink to="/login">Sign in to existing account</RouterLink>
            </Link>
          </Flex>
        </Stack>

        <Box
          bg="bg.panel"
          borderWidth="1px"
          borderColor="border.subtle"
          borderRadius="xl"
          p={{ base: 5, md: 7 }}
          boxShadow="xs"
        >
          <Stack gap={3}>
            <Heading as="h2" size="lg">
              What you can do today
            </Heading>
            <List.Root gap={2} pl={5}>
              <List.Item>
                Run a skill assessment from a plain-language description of your skills
              </List.Item>
              <List.Item>Generate a personalized, milestone-based learning path</List.Item>
              <List.Item>
                Draft and refine a structured resume tailored to your target role
              </List.Item>
              <List.Item>
                Check Indian role demand, illustrative salary ranges, and recommended certifications
              </List.Item>
              <List.Item>See which engine analysed your data (AI or offline rules)</List.Item>
            </List.Root>
          </Stack>
        </Box>
      </Stack>
    </Container>
  );
}

/** Redirects already-signed-in users cleanly without racing `state.from` or flickering during bootstrap. */
function GuestOnlyRoute({ children }: { children: ReactNode }) {
  const { user, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return <SessionCheckSpinner />;
  }

  if (user) {
    const target = resolveSafeRedirect((location.state as { from?: unknown } | null)?.from);
    return <Navigate to={target} replace />;
  }

  return <>{children}</>;
}

function HomeRoute() {
  const { user, initializing } = useAuth();

  if (initializing) {
    return <SessionCheckSpinner />;
  }

  return user ? <Navigate to="/assessment" replace /> : <HomePage />;
}

/** Accessible 404 page for unknown paths. */
function NotFoundPage() {
  const { user } = useAuth();
  return (
    <Container maxW="2xl" px={0}>
      <Box
        bg="bg.panel"
        borderWidth="1px"
        borderColor="border.subtle"
        borderRadius="xl"
        p={{ base: 6, md: 8 }}
        boxShadow="xs"
      >
        <Stack gap={4}>
          <Heading as="h1" size="2xl">
            Page not found
          </Heading>
          <Text color="fg.muted">The page you requested does not exist or may have moved.</Text>
          <div>
            <Link asChild color="brand.fg" fontWeight="semibold" textDecoration="underline">
              <RouterLink to={user ? "/assessment" : "/"}>
                {user ? "Return to skill assessment" : "Return to home"}
              </RouterLink>
            </Link>
          </div>
        </Stack>
      </Box>
    </Container>
  );
}

/** Moves keyboard/AT focus to `#main-content` on SPA route changes while preserving initial skip-link tab order. */
function RouteFocusManager() {
  const { pathname } = useLocation();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    if (previousPathname.current === pathname) {
      return;
    }
    previousPathname.current = pathname;
    document.getElementById("main-content")?.focus();
  }, [pathname]);

  return null;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<HomeRoute />} />
      <Route
        path="/login"
        element={
          <GuestOnlyRoute>
            <LoginPage />
          </GuestOnlyRoute>
        }
      />
      <Route
        path="/register"
        element={
          <GuestOnlyRoute>
            <RegistrationPage />
          </GuestOnlyRoute>
        }
      />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route
        path="/assessment"
        element={
          <ProtectedRoute>
            <SkillAssessment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/learning-path"
        element={
          <ProtectedRoute>
            <LearningPath />
          </ProtectedRoute>
        }
      />
      <Route
        path="/resumes"
        element={
          <ProtectedRoute>
            <ResumesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/market"
        element={
          <ProtectedRoute>
            <MarketInsightsPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/profile"
        element={
          <ProtectedRoute>
            <ProfilePage />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <RouteTitle />
      <RouteFocusManager />
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <Navbar />
      <ActivityStatus />
      <Box
        as="main"
        id="main-content"
        tabIndex={-1}
        flex={1}
        py={{ base: 6, md: 10 }}
        px={{ base: 4, md: 6 }}
      >
        <AppRoutes />
      </Box>
      <Footer />
    </AuthProvider>
  );
}
