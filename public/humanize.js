// ResumeMatch AI — instant "AI-writing tells" + ATS-formatting scanner (runs in the browser, no AI call).
// Patterns are adapted from Wikipedia's "Signs of AI writing" catalog. They are signs, not proof:
// one hit means little, a cluster of different ones is what reads as machine-written.
"use strict";

(function () {
  const AI_WORDS = ["delve", "delves", "delved", "delving", "tapestry", "testament", "pivotal", "crucial", "vibrant",
    "intricate", "intricacies", "meticulous", "meticulously", "showcase", "showcases", "showcased", "showcasing",
    "underscore", "underscores", "underscored", "underscoring", "highlighting", "emphasizing", "foster", "fostered",
    "fostering", "leverage", "leveraged", "leveraging", "bolster", "bolstered", "garner", "garnered", "boasts",
    "enhance", "enhanced", "enhancing", "landscape", "realm", "seamless", "seamlessly", "robust", "synergy",
    "synergies", "multifaceted", "interplay", "spearheaded", "cutting-edge", "game-changer", "ever-evolving",
    "paramount", "invaluable", "holistic", "streamline", "streamlined", "utilize", "utilized", "utilizing",
    "endeavor", "endeavors", "commendable", "unwavering", "adept", "navigate", "navigating", "elevate", "elevated"];

  // id, group ("ai" | "ats"), label, weight, tip, regex (global), optional filter(match, kind)
  const RULES = [
    { id: "vocab", group: "ai", label: "Chatbot vocabulary", weight: 1,
      tip: "Words models overuse. Use the plain word (has, used, led, important) or delete it.",
      rx: new RegExp(`\\b(${AI_WORDS.map((w) => w.replace("-", "\\-")).join("|")})\\b`, "gi") },
    { id: "inflate", group: "ai", label: "Inflated significance", weight: 2,
      tip: "Say what happened instead of how important it was.",
      rx: /\b(stands? as a testament|a testament to|plays? an? (?:vital|crucial|pivotal|key|significant|instrumental) role|in today'?s (?:fast-paced|competitive|digital|ever-changing) (?:world|environment|landscape)|dynamic (?:environment|team)|rich (?:experience|background) in|deep(?:ly)? passionate|proven track record|results-driven|detail-oriented|go-getter|team player|hard-working|self-starter)\b/gi },
    { id: "copula", group: "ai", label: "\"Serves as\" instead of \"is\"", weight: 2,
      tip: "Write \"is\" / \"was\" or use the real verb.",
      rx: /\b(serves as|serving as|stands as|acts as a|functions as a|represents a)\b/gi },
    { id: "ingtail", group: "ai", label: "\"-ing\" clause tacked on", weight: 2,
      tip: "Cut the trailing clause or replace it with the concrete result.",
      rx: /,\s+(?:thereby\s+)?(highlighting|underscoring|showcasing|demonstrating|reflecting|emphasizing|ensuring|contributing to|fostering|enabling|driving|resulting in)\b/gi },
    { id: "parallel", group: "ai", label: "\"Not just X, but Y\" contrast", weight: 2,
      tip: "State the positive claim directly unless someone really believes the opposite.",
      rx: /\b(not (?:only|just|merely)\b[^.\n]{0,80}?\bbut(?: also)?|it'?s not (?:just |only )?[^.\n,]{1,40}, it'?s|rather than)\b/gi },
    { id: "cliche", group: "ai", label: "Cover-letter cliché", weight: 2,
      tip: "Open and close with something specific to you and this job.",
      rx: /\b(I am writing to express my (?:keen |strong )?interest|I am (?:confident|excited) (?:that|to)|look forward to the opportunity|would welcome the opportunity|thank you for (?:your time and )?consideration|I am eager to|aligns? (?:perfectly |well )?with|make a meaningful impact|hit the ground running|bring a unique blend)\b/gi },
    { id: "weasel", group: "ai", label: "Vague attribution", weight: 1,
      tip: "Name who said it, or cut it.",
      rx: /\b(widely (?:regarded|recognized|considered)|experts (?:note|say|agree)|it is (?:widely |generally )?(?:known|believed)|it'?s important to note|it is worth noting)\b/gi },
    { id: "chat", group: "ai", label: "Leftover chatbot text", weight: 5,
      tip: "Delete it: this line was meant for the chatbot user, not the reader.",
      rx: /(^|\n)\s*(certainly|sure|absolutely|of course)[!,.][^\n]*|\b(I hope this helps|feel free to (?:adjust|modify|customi[sz]e)|let me know if you(?:'d| would) like|here(?:'s| is) (?:a|an|the|your) (?:revised|updated|polished|tailored|improved)[^\n]*|as an AI(?: language model)?|as of my (?:last|knowledge) (?:update|cutoff))\b/gi },
    { id: "placeholder", group: "ai", label: "Unfilled placeholder", weight: 5,
      tip: "Fill in or delete the placeholder.",
      rx: /\[(?:your|company|hiring|insert|name|job|position|date|role|address|phone|email)[^\]\n]{0,40}\]|\{\{[^}\n]{1,40}\}\}|\bINSERT_[A-Z_]+/gi },

    { id: "emoji", group: "ats", label: "Emoji or icons", weight: 3,
      tip: "Many ATS parsers drop or garble emoji. Remove them.",
      rx: /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]️?/gu },
    { id: "bullets", group: "ats", label: "Special bullet symbols", weight: 2,
      tip: "Use a plain hyphen \"- \" for bullets.",
      rx: /(^|\n)[ \t]*[•●▪►▶✓✔➢➤■◆★○◦·❖→](?=\s)/g },
    { id: "quotes", group: "ats", label: "Curly quotes", weight: 1,
      tip: "Use straight quotes ' and \".",
      rx: /[“”‘’]/g },
    { id: "dash", group: "ats", label: "Em / en dashes", weight: 1,
      tip: "Use a comma or plain hyphen. Heavy em dash use also reads as AI.",
      rx: /[—–]/g },
    { id: "markdown", group: "ats", label: "Markdown formatting", weight: 3,
      tip: "ATS shows ** and # literally. Use plain text.",
      rx: /\*\*[^*\n]+\*\*|(^|\n)#{1,6}\s|(^|\n)\s*-{3,}\s*(?=\n|$)|\[[^\]\n]+\]\([^)\n]+\)/g },
    { id: "table", group: "ats", label: "Table / column layout", weight: 2,
      tip: "Tables and columns are often read out of order. Use simple lines.",
      rx: /[^\n]*\|[^\n]*\|[^\n]*/g },
    { id: "hidden", group: "ats", label: "Hidden or odd characters", weight: 2,
      tip: "Zero-width spaces, ligatures (ﬁ, ﬂ) or non-breaking spaces copied from a PDF can split keywords.",
      rx: /[​-‍﻿ ﬀ-ﬆ]/g },
    { id: "firstperson", group: "ats", label: "First person in resume", weight: 1, kinds: ["resume", "bullets", "summary"],
      tip: "Resume lines usually drop \"I\" / \"my\": start with the verb.",
      rx: /(^|\n)[ \t]*(?:-\s*)?(I|My)\b/g },
  ];

  const SWAPS = [
    [/\butiliz(e|es|ed|ing)\b/gi, (m, s) => ({ e: "use", es: "uses", ed: "used", ing: "using" }[s.toLowerCase()])],
    [/\bleverag(e|es|ed|ing)\b/gi, (m, s) => ({ e: "use", es: "uses", ed: "used", ing: "using" }[s.toLowerCase()])],
    [/\bspearheaded\b/gi, "led"],
    [/\bshowcas(e|es|ed|ing)\b/gi, (m, s) => ({ e: "show", es: "shows", ed: "showed", ing: "showing" }[s.toLowerCase()])],
    [/\bboasts\b/gi, "has"],
    [/\bdelv(e|es|ed|ing) into\b/gi, (m, s) => ({ e: "look at", es: "looks at", ed: "looked at", ing: "looking at" }[s.toLowerCase()])],
    [/\bserves as\b/gi, "is"], [/\bstands as\b/gi, "is"],
    [/\bin order to\b/gi, "to"],
    [/\bseamlessly\b\s*/gi, ""], [/\bmeticulously\b\s*/gi, ""],
    [/\bendeavou?r(s)?\b/gi, (m, s) => (s ? "efforts" : "effort")],
    [/\bstreamlin(e|es|ed|ing)\b/gi, (m, s) => ({ e: "simplify", es: "simplifies", ed: "simplified", ing: "simplifying" }[s.toLowerCase()])],
    [/\bproven track record of\b/gi, "history of"],
  ];

  const matchCase = (src, out) => (src[0] && src[0] === src[0].toUpperCase() && out ? out[0].toUpperCase() + out.slice(1) : out);

  function scan(text, kind = "general") {
    const findings = [];
    for (const r of RULES) {
      if (r.kinds && !r.kinds.includes(kind)) continue;
      const matches = [];
      r.rx.lastIndex = 0;
      let m;
      while ((m = r.rx.exec(text)) && matches.length < 200) {
        let start = m.index, str = m[0];
        const lead = str.match(/^\n?[ \t]*/)[0];          // don't highlight leading newline / indent
        start += lead.length; str = str.slice(lead.length);
        if (str.trim()) matches.push({ start, end: start + str.length, text: str });
        if (m[0].length === 0) r.rx.lastIndex++;
      }
      if (matches.length) findings.push({ id: r.id, group: r.group, label: r.label, tip: r.tip, weight: r.weight, matches });
    }

    // sentence rhythm: many sentences of near-identical length read as generated
    const sentences = text.replace(/\n+/g, " ").split(/(?<=[.!?])\s+/).map((s) => s.trim().split(/\s+/).length).filter((n) => n > 3);
    if (sentences.length >= 6) {
      const mean = sentences.reduce((a, b) => a + b, 0) / sentences.length;
      const sd = Math.sqrt(sentences.reduce((a, b) => a + (b - mean) ** 2, 0) / sentences.length);
      if (sd / mean < 0.28) {
        findings.push({ id: "rhythm", group: "ai", label: "Uniform sentence length", weight: 2, matches: [],
          tip: `Most sentences are about ${Math.round(mean)} words long. Mix in some shorter and longer ones.` });
      }
    }

    const ai = findings.filter((f) => f.group === "ai");
    const ats = findings.filter((f) => f.group === "ats");
    const aiPoints = ai.reduce((a, f) => a + f.weight * Math.min(f.matches.length || 1, 4), 0);
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const density = words ? aiPoints / Math.max(words / 100, 1) : 0;   // points per 100 words
    const kinds = ai.length;
    let aiLevel = "none";
    if (ai.some((f) => f.id === "chat" || f.id === "placeholder")) aiLevel = "high";
    else if (kinds >= 4 || density >= 6) aiLevel = "high";
    else if (kinds >= 2 || density >= 2.5) aiLevel = "some";
    else if (kinds === 1) aiLevel = "few";
    const atsPoints = ats.reduce((a, f) => a + f.weight, 0);
    const atsLevel = atsPoints === 0 ? "clean" : atsPoints <= 3 ? "minor" : "fix";
    return { findings, aiLevel, atsLevel, aiCount: ai.reduce((a, f) => a + (f.matches.length || 1), 0),
      atsCount: ats.reduce((a, f) => a + f.matches.length, 0), words };
  }

  /** Safe, deterministic fixes that never change meaning. Returns { text, changes[] }. */
  function quickFix(text) {
    const changes = [];
    const step = (label, fn) => { const before = text; text = fn(text); if (text !== before) changes.push(label); };
    step("Removed leftover chatbot lines", (t) => t.replace(/^\s*(certainly|sure|absolutely|of course)[!,.][^\n]*\n?/gim, "")
      .replace(/^[^\n]*\b(I hope this helps|feel free to (?:adjust|modify)|let me know if you(?:'d| would) like)\b[^\n]*\n?/gim, ""));
    step("Removed hidden characters and ligatures", (t) => t.replace(/[​-‍﻿]/g, "").replace(/ /g, " ")
      .replace(/ﬀ/g, "ff").replace(/ﬁ/g, "fi").replace(/ﬂ/g, "fl").replace(/ﬃ/g, "ffi").replace(/ﬄ/g, "ffl"));
    step("Straightened curly quotes", (t) => t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"));
    step("Replaced dashes", (t) => t.replace(/(\d)\s*[–—]\s*(\d|present|now|current)/gi, "$1 - $2")
      .replace(/\s*—\s*/g, ", ").replace(/\s*–\s*/g, " - "));
    step("Replaced special bullets with \"- \"", (t) => t.replace(/^([ \t]*)[•●▪►▶✓✔➢➤■◆★○◦·❖→][ \t]*/gm, "$1- "));
    step("Removed emoji", (t) => t.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]️?[ \t]?/gu, ""));
    step("Removed Markdown", (t) => t.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/^#{1,6}\s+/gm, "")
      .replace(/^\s*-{3,}\s*$/gm, "").replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, "$1 ($2)"));
    step("Swapped chatbot words for plain ones", (t) => {
      for (const [rx, rep] of SWAPS) t = t.replace(rx, (m, ...g) => matchCase(m, typeof rep === "function" ? rep(m, ...g) : rep));
      return t;
    });
    step("Flattened table rows into plain lines", (t) => t.replace(/^[ \t]*\|?([^\n|]*\|[^\n]*?)\|?[ \t]*$/gm,
      (m, row) => row.split("|").map((c) => c.trim()).filter(Boolean).join(", ")));
    step("Tidied spacing", (t) => t.replace(/[ \t]+$/gm, "").replace(/[ \t]+,/g, ",").replace(/,\s*,/g, ",").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n"));
    return { text: text.trim(), changes };
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /** Text as HTML with <mark> around each finding (overlaps skipped). */
  function highlight(text, findings) {
    const ranges = [];
    for (const f of findings) for (const m of f.matches) ranges.push({ ...m, group: f.group, label: f.label, tip: f.tip });
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
    let out = "", pos = 0;
    for (const r of ranges) {
      if (r.start < pos) continue;
      out += esc(text.slice(pos, r.start));
      out += `<mark class="hl-${r.group}" title="${esc(r.label + ": " + r.tip)}">${esc(text.slice(r.start, r.end))}</mark>`;
      pos = r.end;
    }
    return out + esc(text.slice(pos));
  }

  window.Humanizer = { scan, quickFix, highlight };
})();
