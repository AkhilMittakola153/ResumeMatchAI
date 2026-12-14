# 🎯 ResumeMatch AI

Compare a resume with a job description and get:

- **Keyword match score** with the skills you have and the skills the job wants (instant, runs in your browser)
- **AI review**: fit score, strengths, gaps, keywords to add, a tailored summary, stronger bullet points and likely interview questions
- **Cover letter** written from your real resume content
- **Humanizer** tab: highlights chatbot phrasing (based on Wikipedia's *Signs of AI writing* catalog) and ATS-unfriendly formatting as you type, then fixes it
  - **Quick fix** (instant, in the browser): straight quotes, plain bullets, no emoji/Markdown/tables, plain words for "utilized", "spearheaded", "serves as"…
  - **AI rewrite** (`POST /api/humanize`): rewrites structure without inventing facts, keeps job keywords, and warns if any skill keyword was lost
- Export the report as **Markdown** or **Print / save as PDF**

> ATS software parses keywords and layout; it doesn't run AI detectors. The humanizer cleans up both the formatting parsers trip on and the phrasing recruiters notice.

Runs on **Cloudflare Workers** with free open models from [OpenRouter](https://openrouter.ai). Nothing is stored.

## How it works

```
Browser (public/)                          Cloudflare Worker (src/worker.js)        OpenRouter
 ├─ reads PDF / DOCX / TXT                  ├─ holds the API key                     free models
 ├─ instant skill match (240+ skills)  ──▶  ├─ builds the prompt                ──▶  (auto-select,
 └─ shows the report                   ◀──  └─ retries busy models, checks JSON ◀──   retried)
```

| Score | How it's calculated |
|---|---|
| Keyword match | 0.6 × (job skills found in resume ÷ job skills) + 0.4 × wording similarity |
| AI fit score | The model's 0–100 judgement of overall fit |

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars     # add your OpenRouter key
npm run dev                        # http://localhost:8787
```

## Deploy

1. Push to GitHub (`.dev.vars` is git-ignored).
2. Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → **Deploy**.
3. Worker → **Settings** → **Variables and Secrets** → add the secret `OPENROUTER_API_KEY`.
4. Optional: add the secret `ACCESS_CODE` to make it private.
5. Optional: **Settings** → **Domains & Routes** → **Add** → **Custom domain**.

## Notes

- PDFs are read with Mozilla's pdf.js, loaded from cdnjs when a PDF is uploaded. Word files use a small built-in reader.
- The AI is told never to invent experience. Still, review every suggestion before using it.
- Scanned (image-only) PDFs have no text; paste the text instead.
