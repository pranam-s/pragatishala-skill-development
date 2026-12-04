import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client";
import type { MarketInsightsRead } from "../api/types";
import { mockUser, renderWithProviders } from "../test/helpers";
import MarketInsightsPage from "./MarketInsightsPage";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const sampleInsights: MarketInsightsRead = {
  role: "Data Analyst",
  engine_used: "rule_based",
  model_used: null,
  refreshed_at: "2026-09-12T10:00:00Z",
  cached: true,
  insights: {
    role: "Data Analyst",
    demand_level: "high",
    median_salary_range_inr: "6 - 14 LPA",
    growth_outlook: "Strong hiring across SaaS, fintech, and retail analytics.",
    top_skills: ["SQL", "Python", "Excel"],
    trending_skills: ["dbt", "Looker Studio"],
    typical_employers: ["Flipkart", "Swiggy"],
    recommended_certifications: ["Google Data Analytics"],
    advice: ["Publish two end-to-end SQL and dashboard case studies."],
  },
};

describe("MarketInsightsPage", () => {
  it("validates minimum role length before calling the API", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const marketSpy = vi.spyOn(api, "getMarketInsights");

    renderWithProviders(<MarketInsightsPage />, { route: "/market", withUser: true });

    const roleInput = await screen.findByLabelText(/target role/i);
    await waitFor(() => expect(roleInput).toHaveValue("Data Analyst"));
    await user.clear(roleInput);
    await user.type(roleInput, "A");
    await user.click(screen.getByRole("button", { name: /get insights/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 2 characters/i);
    expect(roleInput).toHaveAttribute("aria-invalid", "true");
    expect(marketSpy).not.toHaveBeenCalled();

    await user.type(roleInput, "nalyst");
    expect(roleInput).not.toHaveAttribute("aria-invalid", "true");
  });

  it("loads cached insights and triggers refresh=true on Refresh analysis", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    const marketSpy = vi
      .spyOn(api, "getMarketInsights")
      .mockResolvedValueOnce(sampleInsights)
      .mockResolvedValueOnce({ ...sampleInsights, cached: false });

    renderWithProviders(<MarketInsightsPage />, { route: "/market", withUser: true });

    const roleInput = await screen.findByLabelText(/target role/i);
    await waitFor(() => expect(roleInput).toHaveValue("Data Analyst"));
    await user.click(screen.getByRole("button", { name: /get insights/i }));

    expect(
      await screen.findByRole("heading", { level: 2, name: "Data Analyst" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/6 - 14 LPA/)).toBeInTheDocument();
    expect(screen.getByText(/Demand: high/i)).toBeInTheDocument();
    expect(screen.getByText(/Cached report/i)).toBeInTheDocument();
    expect(screen.getByText(/Flipkart/)).toBeInTheDocument();
    expect(screen.getByText(/Google Data Analytics/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /refresh analysis/i }));

    await waitFor(() => {
      expect(marketSpy).toHaveBeenNthCalledWith(2, "Data Analyst", true);
    });
    expect(await screen.findByText(/^Fresh analysis$/i)).toBeInTheDocument();
  });

  it("surfaces 429 rate-limit messages gracefully in an alert", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);
    vi.spyOn(api, "getMarketInsights").mockRejectedValue(
      new ApiError(429, "Market refresh budget exhausted; try again later"),
    );

    renderWithProviders(<MarketInsightsPage />, { route: "/market", withUser: true });

    const roleInput = await screen.findByLabelText(/target role/i);
    await waitFor(() => expect(roleInput).toHaveValue("Data Analyst"));
    await user.click(screen.getByRole("button", { name: /refresh analysis/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/refresh budget exhausted/i);
  });

  it("separates fetching vs refreshing busy indicators and omits empty section lists", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue(mockUser);

    let resolveRefresh!: (value: MarketInsightsRead) => void;
    vi.spyOn(api, "getMarketInsights").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    renderWithProviders(<MarketInsightsPage />, { route: "/market", withUser: true });
    const roleInput = await screen.findByLabelText(/target role/i);
    await waitFor(() => expect(roleInput).toHaveValue("Data Analyst"));

    await user.click(screen.getByRole("button", { name: /refresh analysis/i }));
    expect(screen.getByRole("button", { name: /refreshing/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /get insights/i })).toBeDisabled();

    resolveRefresh({
      ...sampleInsights,
      cached: false,
      insights: {
        ...sampleInsights.insights,
        top_skills: [],
        trending_skills: [],
        typical_employers: [],
        recommended_certifications: [],
        advice: [],
      },
    });

    expect(
      await screen.findByRole("heading", { level: 2, name: "Data Analyst" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
