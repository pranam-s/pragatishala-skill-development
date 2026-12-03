import { Box, Container, Text } from "@chakra-ui/react";

export default function Footer() {
  return (
    <Box as="footer" bg="bg.emphasized" borderTopWidth="1px" borderColor="border.subtle" mt="auto">
      <Container maxW="6xl" px={{ base: 4, md: 6 }} py={6} centerContent>
        <Text fontSize="sm" color="fg.muted" textAlign="center">
          © {new Date().getFullYear()} PragatiShala — AI-powered skill development for Indian
          learners.
        </Text>
      </Container>
    </Box>
  );
}
