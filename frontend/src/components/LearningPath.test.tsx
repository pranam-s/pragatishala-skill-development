import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client";
import type { LearningPath } from "../api/types";
import { mockUser, renderWithProviders } from "../test/helpers";
import LearningPathPage from "./LearningPath";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const samplePath: LearningPath = {
  id: 3,
  assessment_id: 7,
  target_role: "Data Analyst",
  engine_used: "rule_based",
  created_at: "2026-09-10T12:05:00",
  content: {
    headline: "Your path to Data Analyst: 2 modules, ~50 hours",
    target_role: "Data Analyst",
    total_estimated_hours: 50,
    modules: [
      {
        title: "Foundations: SQL",
        description: "Selects, joins, aggregations.",
        skills_covered: ["SQL", "Joins"],
        estimated_hours: 30,
        resources: [
          "https://sqlbolt.com/",
          "javascript:alert(1)",
          "Practical SQL by Anthony DeBarros",
        ],
        milestone: "Answer 20 analytical questions.",
      },
      {
        title: "Statistics",
        description: "Distributions and hypothesis testing.",
        skills_covered: ["Statistics"],
        estimated_hours: 20,
        resources: [],
        milestone: "Report findings with confidence intervals.",
      },
    ],
    next_steps: ["Schedule weekly study blocks."],
  },
};

describe("LearningPathPage", () => {
  it("offers a generate button before any path exists", () => {
    renderWithProviders(<LearningPathPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: /your learning path/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /generate my learning path/i })).toBeInTheDocument();
  });

  it("generates a path, renders safe links only, and exposes engine & skills", async () => {
    const user = userEvent.setup();
    const generateSpy = vi.spyOn(api, "generateLearningPath").mockResolvedValue(samplePath);

    renderWithProviders(<LearningPathPage />);
    await user.click(screen.getByRole("button", { name: /generate my learning path/i }));

    await waitFor(() => {
      expect(generateSpy).toHaveBeenCalledWith(null);
    });

    expect(await screen.findByText(/2 modules, ~50 hours/i)).toBeInTheDocument();
    const lists = screen.getAllByRole("list");
    expect(lists[0].tagName).toBe("OL");
    expect(screen.getByText(/Foundations: SQL/)).toBeInTheDocument();
    expect(screen.getByText(/Estimated hours: 30/)).toBeInTheDocument();
    expect(screen.getByText(/Skills covered: SQL, Joins/)).toBeInTheDocument();
    expect(screen.getByText(/Engine: offline rule-based/)).toBeInTheDocument();

    // Only http/https URLs become clickable links; unsafe schemes & book titles stay plain text.
    const sqlboltLink = screen.getByRole("link", { name: /sqlbolt/i });
    expect(sqlboltLink).toHaveAttribute("href", "https://sqlbolt.com/");
    expect(sqlboltLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: /javascript:/i })).not.toBeInTheDocument();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(screen.getByText("Practical SQL by Anthony DeBarros")).toBeInTheDocument();
  });

  it("loads saved paths and assessments when signed in", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "listLearningPaths").mockResolvedValue([samplePath]);
    vi.spyOn(api, "listAssessments").mockResolvedValue([
      {
        id: 7,
        target_role: "Data Analyst",
        engine_used: "rule_based",
        created_at: "2026-09-10T12:00:00",
        result: null,
      },
    ]);
    const generateSpy = vi.spyOn(api, "generateLearningPath").mockResolvedValue(samplePath);

    renderWithProviders(<LearningPathPage />, { route: "/learning-path", withUser: true });

    expect(await screen.findByText(/Saved learning paths/i)).toBeInTheDocument();
    const select = screen.getByLabelText(/source assessment/i);
    await user.selectOptions(select, "7");
    await user.type(screen.getByLabelText(/target role override/i), "Analytics Engineer");
    await user.click(screen.getByRole("button", { name: /regenerate my path/i }));

    await waitFor(() => {
      expect(generateSpy).toHaveBeenCalledWith(7, "Analytics Engineer");
    });
  });

  it("points users to the assessment when none exists yet", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "generateLearningPath").mockRejectedValue(
      new ApiError(404, "run a skill assessment first or provide an assessment_id"),
    );

    renderWithProviders(<LearningPathPage />);
    await user.click(screen.getByRole("button", { name: /generate my learning path/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/no assessment found yet/i);
    expect(screen.getByRole("link", { name: /go to skill assessment/i })).toBeInTheDocument();
  });

  it("shows the error message for non-404 failures even when the message mentions assessment", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "generateLearningPath").mockRejectedValue(
      new ApiError(503, "Assessment service temporarily unavailable"),
    );

    renderWithProviders(<LearningPathPage />);
    await user.click(screen.getByRole("button", { name: /generate my learning path/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/assessment service temporarily unavailable/i);
    expect(screen.queryByRole("link", { name: /go to skill assessment/i })).not.toBeInTheDocument();
  });
});
