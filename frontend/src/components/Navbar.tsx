import { Box, Button, Container, Flex, HStack, Link, Text } from "@chakra-ui/react";
import { useState } from "react";
import { NavLink as RouterNavLink, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthContext";
import BrandMark from "./BrandMark";

const NAV_ITEMS = [
  { to: "/assessment", label: "Assessment" },
  { to: "/learning-path", label: "Learning path" },
  { to: "/resumes", label: "Resumes" },
  { to: "/market", label: "Market" },
  { to: "/profile", label: "Profile" },
] as const;

const navLinkStyles = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: "40px",
  paddingInline: "0.5rem",
  borderRadius: "md",
  fontSize: "sm",
  fontWeight: "medium",
  color: "fg",
  textDecoration: "none",
  borderBottomWidth: "2px",
  borderBottomColor: "transparent",
  _hover: {
    color: "brand.fg",
    textDecoration: "underline",
  },
  "&[aria-current='page']": {
    fontWeight: "bold",
    color: "brand.fg",
    borderBottomColor: "brand.solid",
  },
} as const;

/**
 * Top site header and primary navigation. Uses Chakra `<Link asChild>` wrapping
 * React Router's `NavLink` so `aria-current="page"` lives exclusively on the
 * `<a>` element and screen readers get a clean single announcement.
 */
export default function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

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

  return (
    <Box as="header" bg="bg.emphasized" borderBottomWidth="1px" borderColor="border.subtle">
      <Container maxW="6xl" px={{ base: 4, md: 6 }} py={3}>
        <Flex
          as="nav"
          aria-label="Primary"
          align="center"
          justify="space-between"
          wrap="wrap"
          gap={4}
        >
          <Link
            asChild
            display="inline-flex"
            alignItems="center"
            gap={2.5}
            fontFamily="heading"
            fontSize="xl"
            fontWeight="bold"
            color="fg"
            textDecoration="none"
            _hover={{ color: "brand.fg", textDecoration: "none" }}
          >
            <RouterNavLink to={user ? "/assessment" : "/"}>
              <BrandMark size={28} />
              <Text as="span">PragatiShala</Text>
            </RouterNavLink>
          </Link>

          <HStack as="ul" listStyleType="none" gap={{ base: 2, md: 4 }} wrap="wrap" m={0} p={0}>
            {user ? (
              <>
                {NAV_ITEMS.map((item) => (
                  <Box as="li" key={item.to}>
                    <Link asChild {...navLinkStyles}>
                      <RouterNavLink to={item.to}>{item.label}</RouterNavLink>
                    </Link>
                  </Box>
                ))}
                <Box as="li" minW={0} maxW="full">
                  <Text as="span" fontSize="sm" color="fg.muted" overflowWrap="anywhere">
                    Signed in as {user.email}
                  </Text>
                </Box>
                <Box as="li">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    borderColor="border.emphasized"
                    color="fg"
                    bg="bg.panel"
                    _hover={{ bg: "bg.subtle", borderColor: "fg" }}
                    disabled={loggingOut}
                    onClick={handleLogout}
                  >
                    Log out
                  </Button>
                </Box>
              </>
            ) : (
              <>
                <Box as="li">
                  <Link asChild {...navLinkStyles}>
                    <RouterNavLink to="/login">Sign in</RouterNavLink>
                  </Link>
                </Box>
                <Box as="li">
                  <Link
                    asChild
                    display="inline-flex"
                    alignItems="center"
                    minHeight="40px"
                    px={4}
                    borderRadius="md"
                    fontSize="sm"
                    fontWeight="bold"
                    bg="brand.solid"
                    color="brand.contrast"
                    textDecoration="none"
                    _hover={{ bg: "brand.fg", textDecoration: "none" }}
                    _active={{ bg: "brand.700" }}
                  >
                    <RouterNavLink to="/register">Register</RouterNavLink>
                  </Link>
                </Box>
              </>
            )}
          </HStack>
        </Flex>
      </Container>
    </Box>
  );
}
