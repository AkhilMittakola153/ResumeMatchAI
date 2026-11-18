/**
 * ResumeMatch AI — Cloudflare Worker
 *   POST /api/analyze  { resume, job, mode: "analysis" | "cover_letter" }  -> { result, model }
 *   GET  /api/config   -> { accessCodeRequired }
 *
 * Secrets (dashboard → Worker → Settings → Variables and Secrets):
 *   OPENROUTER_API_KEY  required
 *   ACCESS_CODE         optional: visitors must enter this code
 */

const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
export const ROUTER = "openrouter/free";
const TRIES = 3;
const MAX_RESUME = 15000;
const MAX_JOB = 8000;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/analyze" && request.method === "POST") return analyze(request, env);
    if (pathname === "/api/config") return json({ accessCodeRequired: Boolean(env.ACCESS_CODE) });
    if (pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  },
};

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// ---------- prompts ----------
export function analysisPrompt(resume, job) {
  return `You are an experienced technical recruiter and career coach. Compare the RESUME with the JOB DESCRIPTION.

Rules:
- Be honest and specific. Never invent experience, skills or numbers that are not in the resume.
- "improved_bullets" must rewrite REAL lines from the resume (max 5) so they better match the job, using strong action verbs. Keep facts unchanged; if a number is missing, do not make one up.
- Keep each list item to one sentence.

Reply with ONLY a JSON object, no other text, in exactly this shape:
{
  "fit_score": <integer 0-100>,
  "verdict": "<one sentence overall assessment>",
  "strengths": ["<matching strength>", "..."],
  "gaps": ["<missing or weak requirement>", "..."],
  "missing_keywords": ["<important keyword from the job not in the resume>", "..."],
  "improved_bullets": [{"original": "<line from resume>", "improved": "<rewritten line>"}],
  "summary": "<2-3 sentence professional summary tailored to this job, based only on the resume>",
  "interview_questions": ["<likely interview question for this candidate and role>", "..."]
}

RESUME:
${resume}

JOB DESCRIPTION:
${job}`;
}

export function coverLetterPrompt(resume, job) {
  return `Write a cover letter (180-250 words) for this candidate applying to this job.
Rules: use only facts from the resume; never invent experience or numbers. Use the company name and role
from the job description if present. No placeholders in square brackets. Warm, confident, specific tone.
Plain text only, starting with "Dear Hiring Manager,".

RESUME:
${resume}

JOB DESCRIPTION:
${job}`;
}

/** Pull the JSON object out of a model reply (handles ```json fences and extra text). */
export function extractJson(text) {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    if (typeof obj !== "object" || obj === null) return null;
    const list = (v) => (Array.isArray(v) ? v.filter(Boolean).map(String).slice(0, 10) : []);
    return {
      fit_score: Math.max(0, Math.min(100, Math.round(Number(obj.fit_score) || 0))),
      verdict: String(obj.verdict || ""),
      strengths: list(obj.strengths),
      gaps: list(obj.gaps),
      missing_keywords: list(obj.missing_keywords),
      improved_bullets: (Array.isArray(obj.improved_bullets) ? obj.improved_bullets : [])
        .filter((b) => b && b.improved).slice(0, 5)
        .map((b) => ({ original: String(b.original || ""), improved: String(b.improved) })),
      summary: String(obj.summary || ""),
      interview_questions: list(obj.interview_questions),
    };
  } catch {
    return null;
  }
}

// ---------- /api/analyze ----------
async function analyze(request, env) {
  if (env.ACCESS_CODE && request.headers.get("x-access-code") !== env.ACCESS_CODE) {
    return json({ error: "Please enter the access code.", code: "ACCESS" }, 401);
  }
  if (!env.OPENROUTER_API_KEY) return json({ error: "Server is missing OPENROUTER_API_KEY." }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const resume = String(body.resume || "").trim().slice(0, MAX_RESUME);
  const job = String(body.job || "").trim().slice(0, MAX_JOB);
  if (resume.length < 100) return json({ error: "The resume looks too short. Paste or upload the full resume." }, 400);
  if (job.length < 50) return json({ error: "Paste the full job description." }, 400);

  const coverLetter = body.mode === "cover_letter";
  const prompt = coverLetter ? coverLetterPrompt(resume, job) : analysisPrompt(resume, job);

  const errors = [];
  for (let i = 0; i < TRIES; i++) {   // the free router picks a different model on each try
    let res;
    try {
      res = await fetch(OPENROUTER, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "content-type": "application/json",
          "x-title": "ResumeMatch AI",
          "http-referer": new URL(request.url).origin,
        },
        body: JSON.stringify({
          model: ROUTER,
          messages: [{ role: "user", content: prompt }],
          temperature: coverLetter ? 0.6 : 0.2,
          max_tokens: 3000,
          reasoning: { effort: "low", exclude: true },
        }),
      });
    } catch {
      errors.push("network error");
      continue;
    }
    if (res.status === 401) return json({ error: "The server's OpenRouter API key is invalid." }, 502);
    if (!res.ok) { errors.push(`HTTP ${res.status}`); continue; }

    const data = await res.json().catch(() => null);
    const text = data?.choices?.[0]?.message?.content?.trim() || "";
    const model = data?.model || ROUTER;
    if (!text) { errors.push(`${model}: empty reply`); continue; }

    if (coverLetter) return json({ result: text, model });
    const parsed = extractJson(text);
    if (parsed) return json({ result: parsed, model });
    errors.push(`${model}: reply was not valid JSON`);
  }
  return json({ error: "The free AI models are busy right now. Please try again in a minute.", details: errors }, 503);
}
