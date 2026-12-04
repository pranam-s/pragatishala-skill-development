import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Resume } from "../api/types";
import { mockUser, renderWithProviders } from "../test/helpers";
import ResumesPage from "./ResumesPage";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const sampleResume: Resume = {
  id: 11,
  title: "Backend CV",
  target_role: "Backend Developer",
  engine_used: "rule_based",
  created_at: "2026-09-12T10:00:00",
  updated_at: "2026-09-12T10:00:00",
  content: {
    headline: "Asha Verma - Backend Developer",
    professional_summary: "Python and FastAPI developer.",
    skills: ["Python", "FastAPI", "SQL"],
    experience: [{ title: "Software Intern", summary: "- Built REST endpoints." }],
    education: [{ institution: "ABC Institute", details: "B.Tech CS, 2025" }],
    projects: [{ name: "Task Tracker", details: "- Built API with pytest." }],
  },
};

async function renderSignedIn(existing: Resume[] = []) {
  vi.spyOn(api, "me").mockResolvedValue(mockUser);
  const listSpy = vi.spyOn(api, "listResumes").mockResolvedValue(existing);
  renderWithProviders(<ResumesPage />, { route: "/resumes", withUser: true });
  await waitFor(() => {
    expect(listSpy).toHaveBeenCalled();
  });
}

describe("ResumesPage", () => {
  it("validates target role client-side when drafting a resume", async () => {
    const user = userEvent.setup();
    const generateSpy = vi.spyOn(api, "generateResume");
    await renderSignedIn();

    const roleInput = await screen.findByLabelText(/target role/i);
    await user.clear(roleInput);
    await user.click(screen.getByRole("button", { name: /draft resume/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/target role/i);
    expect(generateSpy).not.toHaveBeenCalled();
  });

  it("drafts a new resume and displays structured sections", async () => {
    const user = userEvent.setup();
    const generateSpy = vi.spyOn(api, "generateResume").mockResolvedValue(sampleResume);
    await renderSignedIn();

    const titleInput = screen.getByLabelText(/resume title/i);
    await user.clear(titleInput);
    await user.type(titleInput, "Backend CV");

    const roleInput = screen.getByLabelText(/target role/i);
    await user.clear(roleInput);
    await user.type(roleInput, "Backend Developer");

    await user.type(screen.getByLabelText(/^skills \(comma-separated\)/i), "Python, FastAPI");
    await user.click(screen.getByRole("button", { name: /draft resume/i }));

    await waitFor(() => {
      expect(generateSpy).toHaveBeenCalledWith({
        title: "Backend CV",
        target_role: "Backend Developer",
        skills: ["Python", "FastAPI"],
        experience_text: "",
        education_text: "",
        projects_text: "",
      });
    });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Backend CV" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Asha Verma - Backend Developer")).toBeInTheDocument();
    expect(
      screen.getByText("Python and FastAPI developer.", { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Software Intern/)).toBeInTheDocument();
    expect(screen.getByText(/ABC Institute/)).toBeInTheDocument();
    expect(screen.getByText(/Task Tracker/)).toBeInTheDocument();
  });

  it("edits and saves an existing resume via PATCH while preserving experience, education, and projects", async () => {
    const user = userEvent.setup();
    const updateSpy = vi.spyOn(api, "updateResume").mockResolvedValue({
      ...sampleResume,
      title: "Backend CV v2",
      content: {
        headline: "Asha Verma - Senior Backend Engineer",
        professional_summary: "Updated summary.",
        skills: ["Python", "PostgreSQL"],
        experience: sampleResume.content?.experience ?? [],
        education: sampleResume.content?.education ?? [],
        projects: sampleResume.content?.projects ?? [],
      },
    });
    await renderSignedIn([sampleResume]);

    const headlineInput = await screen.findByLabelText(/headline/i);
    await waitFor(() => expect(headlineInput).toHaveValue("Asha Verma - Backend Developer"));
    await user.clear(headlineInput);
    await user.type(headlineInput, "Asha Verma - Senior Backend Engineer");

    const titleInput = screen.getByLabelText(/edit title/i);
    await user.clear(titleInput);
    await user.type(titleInput, "Backend CV v2");

    const summaryInput = screen.getByLabelText(/professional summary/i);
    await user.clear(summaryInput);
    await user.type(summaryInput, "Updated summary.");

    const skillsInput = screen.getByLabelText(/edit skills/i);
    await user.clear(skillsInput);
    await user.type(skillsInput, "Python, PostgreSQL");

    await user.click(screen.getByRole("button", { name: /save resume/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(11, {
        title: "Backend CV v2",
        content: {
          headline: "Asha Verma - Senior Backend Engineer",
          professional_summary: "Updated summary.",
          skills: ["Python", "PostgreSQL"],
          experience: sampleResume.content?.experience ?? [],
          education: sampleResume.content?.education ?? [],
          projects: sampleResume.content?.projects ?? [],
        },
      });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(/resume saved/i);
  });

  it("validates headline is non-empty before patching a resume", async () => {
    const user = userEvent.setup();
    const updateSpy = vi.spyOn(api, "updateResume");
    await renderSignedIn([sampleResume]);

    const headlineInput = await screen.findByLabelText(/headline/i);
    await waitFor(() => expect(headlineInput).toHaveValue("Asha Verma - Backend Developer"));
    await user.clear(headlineInput);
    await user.click(screen.getByRole("button", { name: /save resume/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/headline cannot be empty/i);
    expect(headlineInput).toHaveAttribute("aria-invalid", "true");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("validates non-empty editTitle, disables selector while saving, and manages editStatus cleanly", async () => {
    const user = userEvent.setup();
    let resolveUpdate!: (value: Resume) => void;
    const updateSpy = vi.spyOn(api, "updateResume").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );

    const secondResume: Resume = {
      ...sampleResume,
      id: 12,
      title: "Data CV",
      target_role: "Data Analyst",
    };
    await renderSignedIn([sampleResume, secondResume]);

    const titleInput = await screen.findByLabelText(/edit title/i);
    await waitFor(() => expect(titleInput).toHaveValue("Backend CV"));

    // Persistent role="status" exists before saving, initially empty.
    const statusBox = screen.getByRole("status");
    expect(statusBox).toBeEmptyDOMElement();

    // Selected card has aria-labelledby matching the selected resume heading.
    const heading = screen.getByRole("heading", { level: 2, name: "Backend CV" });
    expect(heading.closest("[aria-labelledby]")).toHaveAttribute("aria-labelledby", heading.id);

    // Empty editTitle triggers inline role="alert" and aria-invalid="true" without PATCH.
    await user.clear(titleInput);
    await user.click(screen.getByRole("button", { name: /save resume/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/resume title cannot be empty/i);
    expect(titleInput).toHaveAttribute("aria-invalid", "true");
    expect(updateSpy).not.toHaveBeenCalled();

    // Valid edit disables saved-resume selector buttons while saving.
    await user.type(titleInput, "Backend CV Updated");
    expect(titleInput).not.toHaveAttribute("aria-invalid", "true");
    await user.click(screen.getByRole("button", { name: /save resume/i }));

    const secondSelector = screen.getByRole("button", { name: /Data CV/i });
    expect(secondSelector).toBeDisabled();

    resolveUpdate({ ...sampleResume, title: "Backend CV Updated" });
    await waitFor(() => {
      expect(statusBox).toHaveTextContent("Resume saved.");
    });
    expect(secondSelector).toBeEnabled();
    // Top drafting live region does not duplicate "Resume saved."
    expect(screen.queryByText(/Resume #11 saved\./i)).not.toBeInTheDocument();

    // Editing an input clears the saved status banner.
    await user.type(screen.getByLabelText(/professional summary/i), " More detail.");
    expect(statusBox).toBeEmptyDOMElement();
  });
});
