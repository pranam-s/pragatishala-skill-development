import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Assessment } from "../api/types";
import { mockUser, renderWithProviders } from "../test/helpers";
import SkillAssessment from "./SkillAssessment";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const sampleAssessment: Assessment = {
  id: 7,
  target_role: "Data Analyst",
  engine_used: "rule_based",
  created_at: "2026-09-10T12:00:00",
  result: {
    summary: "Detected 3 skills across 2 areas.",
    skills: [
      { name: "Python", category: "programming", level: "intermediate", evidence: "mentioned 2x" },
      { name: "SQL", category: "data", level: "beginner", evidence: "mentioned 1x" },
    ],
    strengths: ["Python"],
    gaps: ["Statistics"],
    recommended_roles: ["Data Analyst", "BI Developer"],
    readiness_score: 55,
  },
};

const earlierAssessment: Assessment = {
  id: 4,
  target_role: "Backend Developer",
  engine_used: "rule_based",
  created_at: "2026-09-09T12:00:00",
  result: {
    summary: "Earlier backend snapshot.",
    skills: [{ name: "FastAPI", category: "backend", level: "advanced", evidence: "built APIs" }],
    strengths: ["FastAPI"],
    gaps: ["Docker"],
    recommended_roles: ["Backend Developer"],
    readiness_score: 72,
  },
};

async function renderSignedIn(history: Assessment[] = []) {
  vi.spyOn(api, "me").mockResolvedValue(mockUser);
  const listSpy = vi.spyOn(api, "listAssessments").mockResolvedValue(history);
  renderWithProviders(<SkillAssessment />, { route: "/assessment", withUser: true });
  await waitFor(() => {
    expect(listSpy).toHaveBeenCalled();
  });
}

describe("SkillAssessment", () => {
  it("renders a labelled textarea and submit button", () => {
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    renderWithProviders(<SkillAssessment />, { route: "/assessment" });

    expect(
      screen.getByRole("heading", { level: 1, name: /skill assessment/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/your skills and experience/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /assess my skills/i })).toBeInTheDocument();
  });

  it("validates minimum non-whitespace length inline without calling the API", async () => {
    const user = userEvent.setup();
    const assessSpy = vi.spyOn(api, "runAssessment");
    await renderSignedIn();

    await user.type(screen.getByLabelText(/your skills and experience/i), "                    ");
    await user.click(screen.getByRole("button", { name: /assess my skills/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 20 non-space/i);
    expect(assessSpy).not.toHaveBeenCalled();
  });

  it("submits the narrative, renders evidence & recommended roles, and announces completion", async () => {
    const user = userEvent.setup();
    const assessSpy = vi
      .spyOn(api, "runAssessment")
      .mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(sampleAssessment), 10)),
      );
    await renderSignedIn();

    await user.type(
      screen.getByLabelText(/your skills and experience/i),
      "I know Python and a bit of SQL from college projects.",
    );
    await user.click(screen.getByRole("button", { name: /assess my skills/i }));

    await waitFor(() => {
      expect(assessSpy).toHaveBeenCalledWith(
        "I know Python and a bit of SQL from college projects.",
        "Data Analyst",
      );
    });

    expect(await screen.findByText(/Assessment #7 results/i)).toBeInTheDocument();
    expect(screen.getByText(/55 \/ 100/)).toBeInTheDocument();
    expect(screen.getByText(/Python — intermediate \(programming\)/)).toBeInTheDocument();
    expect(screen.getByText(/Evidence: mentioned 2x/)).toBeInTheDocument();
    expect(screen.getByText(/Statistics/)).toBeInTheDocument();
    expect(screen.getByText(/BI Developer/)).toBeInTheDocument();
    expect(
      screen.getByText(/Assessment #7 complete\. Readiness score 55 out of 100\./i),
    ).toBeInTheDocument();
  });

  it("keeps previous results visible on error and lets users browse history", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "runAssessment").mockRejectedValue(new Error("Could not validate credentials"));
    await renderSignedIn([sampleAssessment, earlierAssessment]);

    expect(await screen.findByText(/Assessment #7 results/i)).toBeInTheDocument();

    const textarea = screen.getByLabelText(/your skills and experience/i);
    await user.type(textarea, "My draft narrative that must not disappear on failure.");
    await user.click(screen.getByRole("button", { name: /assess my skills/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not validate credentials/i);
    expect(textarea).toHaveValue("My draft narrative that must not disappear on failure.");
    // Previous result stays rendered while replacement failed.
    expect(screen.getByText(/Assessment #7 results/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /#4 · Backend Developer/i }));
    expect(await screen.findByText(/Assessment #4 results/i)).toBeInTheDocument();
  });
});
