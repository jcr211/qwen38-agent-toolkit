#!/usr/bin/env node
// effort-proxy: universal per-turn reasoning-effort controller for Qwen3.8
// (and any chat_template_kwargs-driven effort ladder) as a local OpenAI-
// compatible proxy. Works with ANY harness that supports a custom base URL
// (cline, opencode, pi, oh-my-pi, aider, continue, ...): point the harness at
// http://127.0.0.1:8096/v1 and run your llama.cpp / llama-swap behind it.
//
//   ANALYSIS-PREGATE (no premise verdict yet)        -> medium
//   ANALYSIS-RECON  (verdict seen, no edits yet)     -> low
//   IMPLEMENT clean                                  -> off   (zero thinking)
//   IMPLEMENT, 1 recent failure                      -> low
//   TROUBLE (>=2 failures rising edge / repeat)      -> medium, hold 3 turns
//   ENDGAME (verify marker in last assistant turn)   -> medium
//
// Config via env: EFFORT_UPSTREAM (default http://127.0.0.1:8080),
// EFFORT_PORT (8096), EFFORT_LOG (decisions JSONL, optional),
// EFFORT_DISABLE=1 (pass-through mode).
import http from "node:http";
import fs from "node:fs";

const UPSTREAM = process.env.EFFORT_UPSTREAM || "http://127.0.0.1:8080";
const PORT = parseInt(process.env.EFFORT_PORT || "8096", 10);
const LOG = process.env.EFFORT_LOG || "";
const DISABLED = process.env.EFFORT_DISABLE === "1";

const FAILURE_PATTERNS = [
  /exit (?:code|status)[ :=]+[1-9]/i,
  /traceback \(most recent call last\)/i,
  /command not found/i,
  /no such file/i,
  /assertionerror/i,
  /is not recognized/i,
  /cannot find module/i,
  /^fatal:/im,
  /\b[1-9]\d* failed\b/i,
];
const WINDOW = 4;
const TRIGGER = 2;
const HOLD = 3;
const WRITE_MARKERS = [
  '"name":"edit"',
  '"name": "edit"',
  '"name":"write"',
  '"name": "write"',
  '"name":"multiedit"',
  '"name": "multiedit"',
  '"name":"str_replace',
  '"name":"apply_diff',
  '"name":"write_to_file',
  '"name":"replace_in_file',
  // cline (and kin) embed tool use as XML-style text, not OpenAI tool_calls
  "<write_to_file>",
  "<replace_in_file>",
  "<apply_diff>",
  "<edit_file>",
  // cline CLI 3.x: editor tool with new_text argument (create + str-replace)
  "new_text",
];
const ENDGAME_MARKERS = [
  "npm test",
  "git commit",
  "tsc -b",
  "vitest run",
  "pytest",
  "cargo test",
  "go test",
];
const PREMISE_MARKERS = ["premise verdict", "premise-verdict", "premise check:"];

// Per-conversation state keyed by a stable prefix hash (first user message).
const state = new Map(); // key -> { hold, prevFailures, seq }
function keyOf(messages) {
  const u = messages.find((m) => m.role === "user");
  const text = typeof u?.content === "string" ? u.content : JSON.stringify(u?.content || "");
  let h = 0;
  for (let i = 0; i < Math.min(text.length, 500); i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return String(h);
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => p?.text || "").join("\n");
  return "";
}

function decide(body) {
  const msgs = body.messages || [];
  const st = state.get(keyOf(msgs)) || { hold: 0, prevFailures: 0, seq: 0 };
  st.seq += 1;

  const assistants = msgs.filter((m) => m.role === "assistant");
  const allA = assistants
    .map((m) => textOf(m.content) + JSON.stringify(m.tool_calls || ""))
    .join("\n");
  const lastA = assistants.length
    ? textOf(assistants[assistants.length - 1].content) +
      JSON.stringify(assistants[assistants.length - 1].tool_calls || "")
    : "";
  const wrote = WRITE_MARKERS.some((w) => allA.includes(w));
  const premiseDone = PREMISE_MARKERS.some((w) => allA.toLowerCase().includes(w));
  const endgame = ENDGAME_MARKERS.some((w) => lastA.includes(w));

  let failures = 0;
  const users = msgs.filter((m) => m.role === "user" || m.role === "tool").slice(-WINDOW);
  for (const m of users) {
    const t = textOf(m.content).toLowerCase();
    const blocks = t.includes("<tool_response>") ? t.split("<tool_response>").slice(1) : [t];
    for (const b of blocks) if (FAILURE_PATTERNS.some((re) => re.test(b))) failures += 1;
  }
  const lastTwo = assistants.slice(-2).map((m) => {
    const t = textOf(m.content) + JSON.stringify(m.tool_calls || "");
    const i = t.indexOf("<tool_call>");
    return i >= 0 ? t.slice(i) : t.slice(-400);
  });
  const repeated = lastTwo.length === 2 && lastTwo[0] !== "" && lastTwo[0] === lastTwo[1];

  const phase = !wrote
    ? premiseDone
      ? "analysis-recon"
      : "analysis-pregate"
    : endgame
      ? "endgame"
      : "implement";
  const rising = failures >= TRIGGER && st.prevFailures < TRIGGER;
  if (phase === "implement" && st.hold === 0 && (rising || repeated)) st.hold = HOLD;
  st.prevFailures = failures;

  let effort;
  if (st.hold > 0) {
    effort = "medium";
    st.hold -= 1;
  } else if (phase === "analysis-pregate" || phase === "endgame") effort = "medium";
  else if (phase === "analysis-recon") effort = "low";
  else if (failures >= 1) effort = "low";
  else effort = "off";

  state.set(keyOf(msgs), st);
  if (state.size > 500) state.delete(state.keys().next().value);

  if (LOG) {
    try {
      fs.appendFileSync(
        LOG,
        JSON.stringify({
          ts: Date.now(),
          seq: st.seq,
          phase,
          effort,
          failures,
          repeated,
          hold: st.hold,
        }) + "\n",
      );
    } catch {}
  }
  return { phase, effort };
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = Buffer.concat(chunks);
    if (!DISABLED && req.url.includes("/chat/completions") && body.length) {
      try {
        const parsed = JSON.parse(body.toString("utf8"));
        const { phase, effort } = decide(parsed);
        parsed.chat_template_kwargs =
          effort === "off"
            ? { enable_thinking: false, preserve_thinking: false }
            : { enable_thinking: true, preserve_thinking: false, reasoning_effort: effort };
        console.log(`[effort-proxy] phase=${phase} effort=${effort}`);
        body = Buffer.from(JSON.stringify(parsed));
      } catch {
        /* pass through unparseable bodies */
      }
    }
    const up = http.request(
      UPSTREAM + req.url,
      {
        method: req.method,
        headers: { ...req.headers, host: new URL(UPSTREAM).host, "content-length": body.length },
      },
      (ur) => {
        res.writeHead(ur.statusCode, ur.headers);
        ur.pipe(res);
      },
    );
    up.on("error", (e) => {
      try {
        res.writeHead(502);
        res.end(String(e));
      } catch {}
    });
    up.end(body);
  });
});
server.listen(PORT, () =>
  console.log(`[effort-proxy] listening :${PORT} -> ${UPSTREAM}${DISABLED ? " (DISABLED)" : ""}`),
);
