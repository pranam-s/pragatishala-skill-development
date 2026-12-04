import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

async function expectZeroAxeViolations(page: Page, context: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(
    results.violations,
    `Accessibility violations on ${context}: ${JSON.stringify(results.violations, null, 2)}`,
  ).toEqual([]);
}

test.describe("PragatiShala E2E journey & WCAG 2.1 AA compliance", () => {
  test("covers home, keyboard nav, register, profile, assessment, learning path, resume, market, logout, and state.from redirect", async ({
    page,
  }) => {
    const uniqueEmail = `learner.${Date.now()}@example.com`;
    const password = "StrongPassword!123";

    // 1. Home page & keyboard skip-link verification
    await page.goto("/");
    await expect(page).toHaveTitle("Home — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: "PragatiShala" })).toBeVisible();
    await expect(page.locator("header h1")).toHaveCount(0);
    await expectZeroAxeViolations(page, "HomePage");

    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: /skip to main content/i });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    // 2. Navigate to Register via keyboard/link and check axe
    await page.getByRole("link", { name: /create your free account/i }).click();
    await expect(page).toHaveTitle("Create your account — PragatiShala");
    await expect(page.locator("#main-content")).toBeFocused();
    await expect(
      page.getByRole("heading", { level: 1, name: /create your account/i }),
    ).toBeVisible();
    await expectZeroAxeViolations(page, "RegistrationPage");

    await page.getByLabel(/full name/i).fill("Asha Verma");
    await page.getByLabel(/email address/i).fill(uniqueEmail);
    await page.getByLabel(/^password/i).fill(password);
    await page.getByLabel(/target role/i).fill("Data Analyst");
    await page.getByLabel(/experience level/i).selectOption("fresher");

    const eventsStreamPromise = page.waitForResponse(
      (res) => res.url().includes("/api/v1/events") && res.status() === 200,
    );
    await page.getByRole("button", { name: /create account/i }).click();

    // Lands on /assessment signed in and opens live SSE stream without localStorage tokens
    await expect(page).toHaveURL(/\/assessment$/);
    await expect(page).toHaveTitle("Skill assessment — PragatiShala");
    await expect(page.getByText(`Signed in as ${uniqueEmail}`)).toBeVisible();
    await eventsStreamPromise;
    const storedKeysAfterRegister = await page.evaluate(() => Object.keys(localStorage));
    expect(storedKeysAfterRegister.filter((k) => k.startsWith("pragatishala."))).toEqual([]);

    // 3. Profile update & email verification status
    await page.getByRole("link", { name: /^profile$/i }).click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page).toHaveTitle("Profile — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /your profile/i })).toBeVisible();
    await expect(page.getByText("Not verified")).toBeVisible();
    await expectZeroAxeViolations(page, "ProfilePage");

    await page.getByRole("button", { name: /resend verification email/i }).click();
    await expect(page.getByRole("status")).toContainText(/verification link has been sent/i);

    await page.getByLabel(/full name/i).fill("Asha Verma Updated");
    await page.getByLabel(/target role/i).fill("Backend Developer");
    await page.getByRole("button", { name: /save changes/i }).click();
    await expect(page.getByRole("status")).toContainText(/profile saved/i);

    // 4. Skill assessment invalid validation + valid submission + live SSE banner + history
    await page.getByRole("link", { name: /^assessment$/i }).click();
    await expect(page).toHaveURL(/\/assessment$/);
    await expect(page).toHaveTitle("Skill assessment — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /skill assessment/i })).toBeVisible();

    const narrativeField = page.getByLabel(/your skills and experience/i);
    await narrativeField.fill("too short");
    await page.getByRole("button", { name: /assess my skills/i }).click();
    await expect(page.getByRole("alert")).toContainText(/at least 20 non-space/i);
    await expect(narrativeField).toHaveAttribute("aria-invalid", "true");

    await narrativeField.fill(
      "I have 2 years of experience building REST APIs in Python and FastAPI, writing pytest test suites, and managing PostgreSQL and Docker.",
    );
    await expect(narrativeField).not.toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: /assess my skills/i }).click();

    await expect(page.getByRole("heading", { name: /Assessment #\d+ results/i })).toBeVisible();
    await expect(page.getByText(/Engine: offline rule-based/i)).toBeVisible();
    await expect(page.getByRole("heading", { name: /recommended roles/i })).toBeVisible();
    await expect(page.getByRole("group", { name: /saved assessments/i })).toBeVisible();

    // Live SSE ActivityStatus banner updates against the running backend
    await expect(page.getByText(/Live activity: Skill assessment #\d+ completed/i)).toBeVisible();
    await page.getByRole("button", { name: /dismiss/i }).click();
    await expect(page.getByText(/Live activity:/i)).toHaveCount(0);

    await expectZeroAxeViolations(page, "SkillAssessment");

    // 5. Learning path generation + saved list
    await page.getByRole("link", { name: /^learning path$/i }).click();
    await expect(page).toHaveURL(/\/learning-path$/);
    await expect(page).toHaveTitle("Learning path — PragatiShala");
    await expect(
      page.getByRole("heading", { level: 1, name: /your learning path/i }),
    ).toBeVisible();

    await page.getByRole("button", { name: /generate my learning path/i }).click();
    await expect(page.getByRole("heading", { level: 2, name: /modules/i })).toBeVisible();
    await expect(page.getByText(/Engine: offline rule-based/i)).toBeVisible();
    await expect(page.getByRole("group", { name: /saved learning paths/i })).toBeVisible();
    await expectZeroAxeViolations(page, "LearningPathPage");

    // 6. Resume builder (generate + edit)
    await page.getByRole("link", { name: /^resumes$/i }).click();
    await expect(page).toHaveURL(/\/resumes$/);
    await expect(page).toHaveTitle("Resumes — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /resume builder/i })).toBeVisible();

    await page.getByLabel(/resume title/i).fill("Backend Resume");
    await page.getByLabel(/^skills \(comma-separated\)/i).fill("Python, FastAPI, PostgreSQL");
    await page
      .getByLabel(/experience notes/i)
      .fill("Built internal APIs with FastAPI and automated tests.");
    await page.getByRole("button", { name: /draft resume/i }).click();

    await expect(page.getByRole("heading", { level: 2, name: "Backend Resume" })).toBeVisible();
    await expect(page.getByText(/Engine: offline rule-based/i)).toBeVisible();

    await page.getByLabel(/headline/i).fill("Asha Verma — Senior Backend Developer");
    await page.getByRole("button", { name: /save resume/i }).click();
    await expect(page.getByRole("status")).toContainText(/resume saved/i);
    await expectZeroAxeViolations(page, "ResumesPage");

    // 7. Market insights (fetch + refresh)
    await page.getByRole("link", { name: /^market$/i }).click();
    await expect(page).toHaveURL(/\/market$/);
    await expect(page).toHaveTitle("Market insights — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /market insights/i })).toBeVisible();

    await page.getByRole("button", { name: /get insights/i }).click();
    await expect(page.getByText(/Loaded .* insights/i)).toBeVisible();
    await expect(page.getByText(/Demand:/i)).toBeVisible();
    await expect(page.getByText("Fresh analysis", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /typical employers/i })).toBeVisible();

    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/api/v1/market/insights") &&
          res.url().includes("refresh=true") &&
          res.status() === 200,
      ),
      page.getByRole("button", { name: /refresh analysis/i }).click(),
    ]);
    await expect(page.getByText(/Loaded .* insights/i)).toBeVisible();
    await expect(page.getByText(/Demand:/i)).toBeVisible();
    await expectZeroAxeViolations(page, "MarketInsightsPage");

    // 8. Unknown route (/not-found) & mobile viewport axe + overflow check
    await page.goto("/not-found");
    await expect(page).toHaveTitle("Page not found — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /page not found/i })).toBeVisible();
    await expectZeroAxeViolations(page, "NotFoundPage");

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/assessment");
    await expect(page.getByRole("heading", { level: 1, name: /skill assessment/i })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: /skip to main content/i })).toBeFocused();
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
    await expectZeroAxeViolations(page, "SkillAssessment mobile 375x812");

    // 9. Logout & protected-route state.from redirect preservation + invalid login alert
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: /log out/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page).toHaveTitle("Sign in — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /sign in/i })).toBeVisible();
    await expectZeroAxeViolations(page, "LoginPage");

    await page.goto("/resumes");
    await expect(page).toHaveURL(/\/login$/);

    await page.getByLabel(/email address/i).fill(uniqueEmail);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page).toHaveURL(/\/resumes$/);
    await expect(page).toHaveTitle("Resumes — PragatiShala");
    await expect(page.getByRole("heading", { level: 1, name: /resume builder/i })).toBeVisible();
    const storedKeysAfterLogin = await page.evaluate(() => Object.keys(localStorage));
    expect(storedKeysAfterLogin.filter((k) => k.startsWith("pragatishala."))).toEqual([]);

    // 10. Account recovery & email verification routes (desktop & mobile WCAG 2.1 AA)
    await page.getByRole("button", { name: /log out/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByRole("link", { name: /forgot password\?/i }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);
    await expect(page).toHaveTitle("Forgot password — PragatiShala");
    await expectZeroAxeViolations(page, "ForgotPasswordPage");

    await page.getByLabel(/email address/i).fill(uniqueEmail);
    await page.getByRole("button", { name: /send reset link/i }).click();
    await expect(page.getByRole("status")).toContainText(/password reset link has been sent/i);

    await page.goto("/reset-password?token=demo-reset-token");
    await expect(page).toHaveTitle("Reset password — PragatiShala");
    await expect(page.getByLabel(/reset token/i)).toHaveValue("demo-reset-token");
    await expectZeroAxeViolations(page, "ResetPasswordPage");

    await page.goto("/verify-email");
    await expect(page).toHaveTitle("Verify email — PragatiShala");
    await expectZeroAxeViolations(page, "VerifyEmailPage");

    await page.setViewportSize({ width: 375, height: 812 });
    for (const [route, label] of [
      ["/forgot-password", "ForgotPasswordPage mobile 375x812"],
      ["/reset-password?token=demo-reset-token", "ResetPasswordPage mobile 375x812"],
      ["/verify-email", "VerifyEmailPage mobile 375x812"],
    ] as const) {
      await page.goto(route);
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      expect(mobileOverflow).toBe(false);
      await expectZeroAxeViolations(page, label);
    }
  });
});
