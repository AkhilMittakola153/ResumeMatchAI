// ResumeMatch AI — browser side
"use strict";

const $ = (id) => document.getElementById(id);
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
const CODE_KEY = "resumematch.accessCode";
let lastAnalysis = null;   // { instant, ai, model }
let busy = false;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
function getCode() { try { return localStorage.getItem(CODE_KEY) || ""; } catch { return ""; } }
function setCode(v) { try { v ? localStorage.setItem(CODE_KEY, v) : localStorage.removeItem(CODE_KEY); } catch {} }

// ======================= reading files =======================
function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => fail(new Error("Couldn't load the PDF reader."));
    document.head.appendChild(s);
  });
}

async function readPdf(buf) {
  if (!window.pdfjsLib) {
    await loadScript(PDFJS + "pdf.min.js");
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js";
  }
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => it.str + (it.hasEOL ? "\n" : " ")).join(""));
  }
  return pages.join("\n\n");
}

/** Minimal .docx reader: a .docx is a zip; we unzip word/document.xml with the browser's own inflater. */
async function readDocx(buf) {
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("This doesn't look like a valid .docx file.");
  const entries = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < entries; n++) {
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
    if (name === "word/document.xml") {
      const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      let bytes = new Uint8Array(buf, start, size);
      if (method === 8) {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      }
      const xml = dec.decode(bytes);
      const text = xml
        .replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n")
        .replace(/<\/w:p>\s*<\/w:tc>/g, " | ").replace(/\s*\|\s*<\/w:tr>/g, "\n")   // table cells / rows
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, "");
      const t = document.createElement("textarea");
      t.innerHTML = text;               // decodes &amp; etc.
      return t.value.replace(/\n{3,}/g, "\n\n").trim();
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("No text found in this .docx file.");
}

async function readFile(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("File is over 10 MB.");
  const ext = file.name.toLowerCase().split(".").pop();
  const buf = await file.arrayBuffer();
  if (ext === "pdf") return readPdf(buf);
  if (ext === "docx") return readDocx(buf);
  if (ext === "doc") throw new Error("Old .doc files aren't supported. Save as .docx or PDF.");
  return new TextDecoder().decode(buf);
}

async function handleFile(file) {
  const hint = $("resumeHint");
  hint.textContent = `Reading ${file.name}…`;
  try {
    const text = (await readFile(file)).trim();
    if (!text) throw new Error("No text found. It may be a scanned image; paste the text instead.");
    $("resume").value = text;
    updateHints();
    hint.textContent = `✅ ${file.name} · ${words(text)} words (you can edit the text)`;
  } catch (e) {
    hint.innerHTML = `<span class="error">⚠️ ${esc(e.message)}</span>`;
  }
}

// ======================= instant keyword match =======================
const STOP = new Set(("a an the and or of to in on at by for with from as is are was were be been this that these those " +
  "you your we our they their it its will shall can could should would may might must have has had do does " +
  "not no but if then than so such into over under about across per via etc also more most other who what " +
  "which when where how all any each every work working role team candidate experience years year job " +
  "responsibilities requirements required preferred skills ability strong good excellent").split(" "));

function findSkills(text) {
  const found = new Set();
  for (const s of window.SKILLS || []) {
    const rx = new RegExp(`(?<![A-Za-z0-9+#.])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9+#])`, "i");
    if (rx.test(text)) found.add(s);
  }
  return found;
}

function termVector(text) {
  const v = new Map();
  for (const t of text.toLowerCase().match(/[a-z][a-z+#.]{1,}/g) || []) {
    const w = t.replace(/\.+$/, "");
    if (!STOP.has(w) && w.length > 2) v.set(w, (v.get(w) || 0) + 1);
  }
  return v;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [k, x] of a) { na += x * x; if (b.has(k)) dot += x * b.get(k); }
  for (const [, y] of b) nb += y * y;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function instantMatch(resume, job) {
  const rs = findSkills(resume);
  const js = findSkills(job);
  const matched = [...js].filter((s) => rs.has(s)).sort();
  const missing = [...js].filter((s) => !rs.has(s)).sort();
  const sim = cosine(termVector(resume), termVector(job));
  const coverage = js.size ? matched.length / js.size : 0;
  // similarity of two different documents rarely exceeds ~0.5, so it is scaled up (capped at 1)
  const textScore = Math.min(1, sim * 2);
  const score = Math.round(100 * (js.size ? 0.6 * coverage + 0.4 * textScore : textScore));
  return { score, matched, missing, coverage, sim, jobSkillCount: js.size };
}

function scoreLabel(score) {
  if (score >= 75) return ["Strong match", "var(--good)", "Your resume covers most of what this job asks for."];
  if (score >= 50) return ["Good match", "var(--accent)", "A solid base. Add the missing skills you genuinely have."];
  if (score >= 30) return ["Partial match", "var(--warn)", "Several key requirements are missing or not mentioned."];
  return ["Weak match", "var(--bad)", "This resume and job overlap very little."];
}

// ======================= rendering =======================
function chips(list, cls, emptyText) {
  return list.length ? list.map((s) => `<span class="chip ${cls}">${esc(s)}</span>`).join("")
    : `<span class="empty-note">${emptyText}</span>`;
}

function renderInstant(m) {
  const [label, color, text] = scoreLabel(m.score);
  const ring = $("ring");
  ring.style.setProperty("--c", color);
  let shown = 0;
  const target = m.score;
  const tick = () => { shown = Math.min(target, shown + 3); ring.style.setProperty("--p", shown); $("scoreNum").textContent = shown; if (shown < target) requestAnimationFrame(tick); };
  tick();
  $("scoreLabel").textContent = label;
  $("scoreLabel").style.color = color;
  $("scoreText").textContent = m.jobSkillCount
    ? `${text} You have ${m.matched.length} of ${m.jobSkillCount} skills found in the job description.`
    : "No known skills were detected in the job description, so this score is based on wording overlap only.";
  $("matched").innerHTML = chips(m.matched, "good", "None of the job's listed skills were found.");
  $("missing").innerHTML = chips(m.missing, "bad", "🎉 Nothing missing from our skill list.");
  $("matchedCount").textContent = `(${m.matched.length})`;
  $("missingCount").textContent = `(${m.missing.length})`;
}

function list(items) {
  return items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="empty-note">—</p>`;
}

function renderAI(ai, model) {
  const [, color] = scoreLabel(ai.fit_score);
  $("aiModel").textContent = model ? `by ${model}` : "";
  let html = `<div class="ai-score"><b style="color:${color}">${ai.fit_score}/100</b><span>${esc(ai.verdict)}</span></div>`;
  html += `<div class="grid2"><div class="section"><h4>💪 Strengths</h4>${list(ai.strengths)}</div>
           <div class="section"><h4>⚠️ Gaps</h4>${list(ai.gaps)}</div></div>`;
  if (ai.missing_keywords.length) {
    html += `<div class="section"><h4>🔑 Keywords to add (only if true for you)</h4><div class="chips">${chips(ai.missing_keywords, "neutral", "")}</div></div>`;
  }
  if (ai.summary) {
    html += `<div class="section"><h4>📝 Tailored summary</h4><div class="summary-box"><span id="summaryText">${esc(ai.summary)}</span>
             <button class="btn small" data-copy="summaryText">Copy</button></div></div>`;
  }
  if (ai.improved_bullets.length) {
    html += `<div class="section"><h4>✨ Stronger bullet points</h4>` + ai.improved_bullets.map((b, i) => `
      <div class="bullet-pair">${b.original ? `<div class="before">${esc(b.original)}</div>` : ""}
        <div class="after"><span id="bullet${i}">${esc(b.improved)}</span><button class="btn small" data-copy="bullet${i}">Copy</button></div>
      </div>`).join("") + `</div>`;
  }
  if (ai.interview_questions.length) {
    html += `<div class="section"><h4>🎤 Likely interview questions</h4>${list(ai.interview_questions)}</div>`;
  }
  $("aiBody").innerHTML = html;
}

function renderAIError(message) {
  $("aiModel").textContent = "";
  $("aiBody").innerHTML = `<p class="error">⚠️ ${esc(message)}</p><button id="retryAI" class="btn small">Try again</button>`;
  $("retryAI").onclick = () => runAI();
}

const skeleton = () => `<div class="skeleton" style="width:60%"></div><div class="skeleton"></div><div class="skeleton" style="width:85%"></div><div class="skeleton" style="width:70%"></div><p class="muted small-text">Asking the AI… this can take 10–30 seconds.</p>`;

// ======================= server calls =======================
async function callApi(mode) {
  const headers = { "content-type": "application/json" };
  if (getCode()) headers["x-access-code"] = getCode();
  const res = await fetch("/api/analyze", {
    method: "POST", headers,
    body: JSON.stringify({ resume: $("resume").value, job: $("job").value, mode }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === "ACCESS") { setCode(""); askForCode(true); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `Server error (HTTP ${res.status})`);
  return data;
}

async function runAI() {
  $("aiBody").innerHTML = skeleton();
  try {
    const { result, model } = await callApi("analysis");
    lastAnalysis.ai = result;
    lastAnalysis.model = model;
    renderAI(result, model);
  } catch (e) {
    renderAIError(e.message);
  }
}

async function analyze() {
  const resume = $("resume").value.trim();
  const job = $("job").value.trim();
  if (words(resume) < 30) { alertHint("resumeHint", "Add your resume first (at least a few lines)."); return; }
  if (words(job) < 15) { alertHint("jobHint", "Paste the full job description."); return; }
  if (busy) return;
  busy = true;
  $("analyze").disabled = true;
  $("analyze").textContent = "Analyzing…";
  lastAnalysis = { instant: instantMatch(resume, job), ai: null, model: "" };
  $("results").hidden = false;
  $("letterCard").hidden = true;
  renderInstant(lastAnalysis.instant);
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  await runAI();
  busy = false;
  $("analyze").disabled = false;
  $("analyze").textContent = "Analyze again";
}

async function writeLetter() {
  const btn = $("letter");
  btn.disabled = true;
  btn.textContent = "Writing…";
  $("letterCard").hidden = false;
  $("letterText").innerHTML = skeleton();
  try {
    const { result } = await callApi("cover_letter");
    $("letterText").textContent = result;
    lastAnalysis.letter = result;
  } catch (e) {
    $("letterText").innerHTML = `<p class="error">⚠️ ${esc(e.message)}</p>`;
  }
  btn.disabled = false;
  btn.textContent = "✉️ Rewrite cover letter";
}

function alertHint(id, msg) { $(id).innerHTML = `<span class="error">⚠️ ${esc(msg)}</span>`; }

function updateHints() {
  $("resumeHint").textContent = `${words($("resume").value)} words`;
  $("jobHint").textContent = `${words($("job").value)} words`;
}

// ======================= report =======================
function downloadReport() {
  if (!lastAnalysis) return;
  const { instant: m, ai, letter } = lastAnalysis;
  const L = [`# ResumeMatch AI report`, ``, `**Keyword match:** ${m.score}% (${scoreLabel(m.score)[0]})`, ``,
    `**Skills you have:** ${m.matched.join(", ") || "—"}`, ``, `**Skills the job wants:** ${m.missing.join(", ") || "—"}`];
  if (ai) {
    const sec = (t, a) => a.length ? [``, `## ${t}`, ...a.map((x) => `- ${x}`)] : [];
    L.push(``, `## AI fit score: ${ai.fit_score}/100`, ai.verdict, ...sec("Strengths", ai.strengths), ...sec("Gaps", ai.gaps),
      ...sec("Keywords to add", ai.missing_keywords));
    if (ai.summary) L.push(``, `## Tailored summary`, ai.summary);
    if (ai.improved_bullets.length) L.push(``, `## Stronger bullet points`, ...ai.improved_bullets.map((b) => `- ${b.improved}`));
    L.push(...sec("Likely interview questions", ai.interview_questions));
  }
  if (letter) L.push(``, `## Cover letter`, letter);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([L.join("\n")], { type: "text/markdown" }));
  a.download = "resumematch-report.md";
  a.click();
  URL.revokeObjectURL(a.href);
}

// ======================= sample data (fictional) =======================
const SAMPLE_RESUME = `SAMPLE CANDIDATE
Thermal & CFD Engineer | sample.candidate@example.com

SUMMARY
Mechanical engineer with 2 years of experience in electronics cooling and CFD simulation.

EXPERIENCE
Graduate Research Assistant, University Thermal Lab (2024 - Present)
- Did simulations of microchannel heat sinks in Ansys Icepak for 3D stacked chips.
- Worked on grid independence study and validated results against published data.
- Wrote Python scripts to post-process temperature data.

Design Engineer Intern, Sample Electronics Pvt Ltd (2022 - 2023)
- Helped with heat sink design for power modules using SolidWorks.
- Responsible for thermal testing of prototypes.

EDUCATION
M.Tech, Thermal Engineering (2027)
B.E., Mechanical Engineering (2022)

SKILLS
Ansys Icepak, Ansys Fluent, CFD, SolidWorks, Python, MATLAB, Excel, heat transfer`;

const SAMPLE_JOB = `Thermal Analysis Engineer - Semiconductor Packaging

We are looking for a Thermal Analysis Engineer to support next-generation chip packaging.

Responsibilities:
- Perform thermal simulations of semiconductor packages using Ansys Icepak or FloTHERM.
- Run CFD and FEA studies, including mesh independence and model validation.
- Automate simulation workflows with Python.
- Work with design teams to optimize heat sinks and cold plates.
- Present results to stakeholders and write technical reports.

Requirements:
- M.Tech/MS in Mechanical or Thermal Engineering.
- Experience with Ansys Icepak, Ansys Fluent, FEA and CFD.
- Python scripting; knowledge of Abaqus or ANSYS Mechanical is a plus.
- Strong communication and problem solving skills.`;

// ======================= access code =======================
function askForCode(wrong) {
  $("accessError").hidden = !wrong;
  $("accessInput").value = "";
  if (!$("accessDialog").open) $("accessDialog").showModal();
}

// ======================= start =======================
function init() {
  $("resume").addEventListener("input", updateHints);
  $("job").addEventListener("input", updateHints);
  $("file").onchange = (e) => e.target.files[0] && handleFile(e.target.files[0]);
  const drop = $("drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault(); drop.classList.remove("over");
    if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });
  $("analyze").onclick = analyze;
  $("letter").onclick = writeLetter;
  $("download").onclick = downloadReport;
  $("print").onclick = () => window.print();
  $("sample").onclick = () => { $("resume").value = SAMPLE_RESUME; $("job").value = SAMPLE_JOB; updateHints(); };
  $("accessForm").onsubmit = () => setCode($("accessInput").value.trim());
  document.addEventListener("click", (e) => {
    const id = e.target.dataset && e.target.dataset.copy;
    if (!id) return;
    navigator.clipboard.writeText($(id).innerText).then(() => {
      const old = e.target.textContent; e.target.textContent = "Copied ✓";
      setTimeout(() => (e.target.textContent = old), 1500);
    }).catch(() => {});
  });
  fetch("/api/config").then((r) => r.json()).then((c) => { if (c.accessCodeRequired && !getCode()) askForCode(false); }).catch(() => {});
  updateHints();
}
init();
