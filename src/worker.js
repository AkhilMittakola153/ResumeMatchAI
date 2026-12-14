/**
 * ResumeMatch AI — Cloudflare Worker
 *   POST /api/analyze   { resume, job, mode: "analysis" | "cover_letter" }  -> { result, model }
 *   POST /api/humanize  { text, kind: "resume" | "bullets" | "summary" | "cover_letter" | "general", job? }
 *                       -> { result: { text, changes[] }, model }
 *   GET  /api/config    -> { accessCodeRequired }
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
const MAX_HUMANIZE = 12000;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && (pathname === "/api/analyze" || pathname === "/api/humanize")) {
      if (env.ACCESS_CODE && request.headers.get("x-access-code") !== env.ACCESS_CODE) {
        return json({ error: "Please enter the access code.", code: "ACCESS" }, 401);
      }
      if (!env.OPENROUTER_API_KEY) return json({ error: "Server is missing OPENROUTER_API_KEY." }, 500);
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
      return pathname === "/api/analyze" ? analyze(body, request, env) : humanize(body, request, env);
    }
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

// ---------- shared writing rules ----------
// Based on Wikipedia's "Signs of AI writing" catalog plus what ATS parsers need.
export const STYLE_RULES = `Writing style (important):
- Write like a specific person, not a chatbot. Plain words, concrete nouns, real numbers from the source.
- Do NOT use these words: delve, tapestry, testament, pivotal, crucial, vibrant, intricate, meticulous, showcase, showcasing, underscore, highlighting, emphasizing, foster, fostering, leverage, bolster, garner, boasts, enhance, landscape, realm, seamless, robust, synergy, multifaceted, dynamic, passionate, spearheaded, cutting-edge, game-changer.
- Never write "serves as", "stands as" or "plays a vital role" when "is" or a plain verb works.
- No "not only X but also Y", "it's not X, it's Y" or "Y rather than X" contrasts.
- Do not group things in threes by habit; list as many items as the facts support.
- Do not end sentences with an "-ing" clause that adds meaning (", demonstrating…", ", ensuring…").
- No closing summary line, no "I am confident that…", no "I look forward to the opportunity to contribute".
- Vary sentence length naturally. Mostly short and medium sentences.
ATS formatting (important):
- Plain text only: no Markdown, no bold, no emoji, no tables, no special bullet symbols (use "- " for bullets).
- Straight quotes and apostrophes. Use commas or a hyphen instead of em dashes.
- Keep job-relevant keywords and tool names spelled exactly as in the source (e.g. "Ansys Fluent", "Python").`;

// ---------- prompts ----------
export function analysisPrompt(resume, job) {
  return `You are an experienced technical recruiter and career coach. Compare the RESUME with the JOB DESCRIPTION.

Rules:
- Be honest and specific. Never invent experience, skills or numbers that are not in the resume.
- "improved_bullets" must rewrite REAL lines from the resume (max 5) so they better match the job, starting with a strong plain verb (built, ran, cut, designed, wrote). Keep facts unchanged; if a number is missing, do not make one up.
- Keep each list item to one sentence.

${STYLE_RULES}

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
from the job description if present. No placeholders in square brackets. Confident, specific, human tone.
Open with something concrete from the resume that fits the job, not with "I am writing to express my interest".
Start with "Dear Hiring Manager," and end with "Sincerely," on its own line.

${STYLE_RULES}

RESUME:
${resume}

JOB DESCRIPTION:
${job}`;
}

const KIND_HINT = {
  resume: "This is a full resume. Keep every section heading, date, company, title, degree and number exactly. Use standard headings (Summary, Experience, Education, Skills, Projects). Each bullet starts with a plain past-tense verb.",
  bullets: "These are resume bullet points. Keep one bullet per line, each starting with \"- \" and a plain past-tense verb. Keep every number and tool name.",
  summary: "This is a resume summary. Keep it to 2-3 sentences, no first-person \"I\", no buzzwords.",
  cover_letter: "This is a cover letter. Keep the greeting and sign-off. 180-280 words.",
  general: "This is general career writing (e.g. LinkedIn About, email). Keep the meaning and length.",
};

export function humanizePrompt(text, kind, job) {
  return `Rewrite the TEXT below so it reads like a real person wrote it and parses cleanly in applicant tracking systems (ATS).

${KIND_HINT[kind] || KIND_HINT.general}

Hard rules:
- Keep every fact, name, date, number, tool and skill. Never add experience, numbers or claims that are not in the text.
- If something vague cannot be made specific from the text, cut it instead of inventing detail.
- Do not just swap synonyms; fix the sentence structure too.
${job ? "- Where the text already supports it, prefer the exact keyword spelling used in the JOB DESCRIPTION.\n" : ""}
${STYLE_RULES}

Reply with ONLY a JSON object, no other text:
{
  "text": "<the rewritten text, plain text with \\n line breaks>",
  "changes": ["<short note on one kind of change you made>", "..."]
}

TEXT:
${text}
${job ? `\nJOB DESCRIPTION (for keyword spelling only):\n${job}` : ""}`;
}

// ---------- parsing ----------
function parseObject(text) {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    return typeof obj === "object" && obj !== null ? obj : null;
  } catch {
    return null;
  }
}

const list = (v, n = 10) => (Array.isArray(v) ? v.filter(Boolean).map(String).slice(0, n) : []);

/** Pull the analysis JSON out of a model reply (handles ```json fences and extra text). */
export function extractJson(text) {
  const obj = parseObject(text);
  if (!obj) return null;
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
}

export function extractHumanized(text) {
  const obj = parseObject(text);
  if (!obj || typeof obj.text !== "string" || !obj.text.trim()) return null;
  return { text: obj.text.trim(), changes: list(obj.changes, 8) };
}

// ---------- model call with retries ----------
async function callModel(prompt, temperature, request, env, parse) {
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
          temperature,
          max_tokens: 4000,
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

    const parsed = parse(text);
    if (parsed) return json({ result: parsed, model });
    errors.push(`${model}: reply was not in the expected format`);
  }
  return json({ error: "The free AI models are busy right now. Please try again in a minute.", details: errors }, 503);
}

// ---------- /api/analyze ----------
async function analyze(body, request, env) {
  const resume = String(body.resume || "").trim().slice(0, MAX_RESUME);
  const job = String(body.job || "").trim().slice(0, MAX_JOB);
  if (resume.length < 100) return json({ error: "The resume looks too short. Paste or upload the full resume." }, 400);
  if (job.length < 50) return json({ error: "Paste the full job description." }, 400);

  if (body.mode === "cover_letter") {
    return callModel(coverLetterPrompt(resume, job), 0.6, request, env, (t) => t.replace(/\*\*/g, ""));
  }
  return callModel(analysisPrompt(resume, job), 0.2, request, env, extractJson);
}

// ---------- /api/humanize ----------
async function humanize(body, request, env) {
  const text = String(body.text || "").trim().slice(0, MAX_HUMANIZE);
  const job = String(body.job || "").trim().slice(0, MAX_JOB);
  const kind = KIND_HINT[body.kind] ? body.kind : "general";
  if (text.length < 20) return json({ error: "Add some text to humanize (at least a sentence)." }, 400);
  return callModel(humanizePrompt(text, kind, job), 0.5, request, env, extractHumanized);
}
