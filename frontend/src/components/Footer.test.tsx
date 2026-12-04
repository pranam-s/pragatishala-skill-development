import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../test/helpers";
import Footer from "./Footer";

describe("Footer", () => {
  it("renders a contentinfo landmark with the current year and PragatiShala attribution", () => {
    renderWithProviders(<Footer />);
    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent(String(new Date().getFullYear()));
    expect(footer).toHaveTextContent(/PragatiShala/i);
  });
});
