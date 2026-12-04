/** Types mirroring the backend Pydantic schemas (see backend/app/schemas.py). */

export interface User {
  id: number;
  email: string;
  full_name: string;
  email_verified: boolean;
  target_role: string | null;
  experience_level: string | null;
  created_at: string;
}

export interface CsrfTokenResponse {
  csrf_token: string;
}

export interface MessageResponse {
  message: string;
}

export interface TokenPair {
  token_type: "bearer";
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export interface SkillScore {
  name: string;
  category: string;
  level: "beginner" | "intermediate" | "advanced" | "expert";
  evidence: string;
}

export interface AssessmentResult {
  summary: string;
  skills: SkillScore[];
  strengths: string[];
  gaps: string[];
  recommended_roles: string[];
  readiness_score: number;
}

export interface Assessment {
  id: number;
  target_role: string | null;
  result: AssessmentResult | null;
  engine_used: string;
  created_at: string;
}

export interface LearningModule {
  title: string;
  description: string;
  skills_covered: string[];
  estimated_hours: number;
  resources: string[];
  milestone: string;
}

export interface LearningPathContent {
  headline: string;
  target_role: string | null;
  total_estimated_hours: number;
  modules: LearningModule[];
  next_steps: string[];
}

export interface LearningPath {
  id: number;
  assessment_id: number | null;
  target_role: string | null;
  content: LearningPathContent | null;
  engine_used: string;
  created_at: string;
}

export interface ResumeContent {
  headline: string;
  professional_summary: string;
  skills: string[];
  experience: Record<string, string>[];
  education: Record<string, string>[];
  projects: Record<string, string>[];
}

export interface Resume {
  id: number;
  title: string;
  target_role: string | null;
  content: ResumeContent | null;
  engine_used: string;
  created_at: string;
  updated_at: string;
}

export interface ResumeGeneratePayload {
  title?: string;
  target_role: string;
  skills?: string[];
  experience_text?: string;
  education_text?: string;
  projects_text?: string;
}

export interface ResumeUpdatePayload {
  title?: string | null;
  content?: ResumeContent | null;
}

export interface MarketInsights {
  role: string;
  demand_level: "low" | "moderate" | "high" | "very high";
  median_salary_range_inr: string;
  growth_outlook: string;
  top_skills: string[];
  trending_skills: string[];
  typical_employers: string[];
  recommended_certifications: string[];
  advice: string[];
}

export interface MarketInsightsRead {
  role: string;
  insights: MarketInsights;
  engine_used: string;
  model_used: string | null;
  refreshed_at: string;
  cached: boolean;
}

export interface PlatformEvent {
  type: string;
  message: string;
  payload: Record<string, unknown>;
}

/**
 * Experience levels, mirrored from the backend `Literal` in
 * backend/app/schemas.py (single source of truth: keep in sync).
 */
export const EXPERIENCE_LEVELS = [
  { value: "fresher", label: "Fresher" },
  { value: "student", label: "Student" },
  { value: "junior", label: "Junior (1-3 years)" },
  { value: "mid", label: "Mid-level (3-7 years)" },
  { value: "senior", label: "Senior (7+ years)" },
] as const;
