// Longspear effort controller v7: three-stage analysis + oracle demoted to
// telemetry-only.
//
//   ANALYSIS-PREGATE (no premise verdict yet)        -> medium  (buy the audit once)
//   ANALYSIS-RECON  (premise verdict seen, no edits) -> low     (mechanical evidence collection)
//   IMPLEMENT clean                                  -> off
//   IMPLEMENT, 1 failure in window                   -> low
//   TROUBLE (>=2 failures RISING EDGE or repeat)     -> medium, hold 3 (no re-arm while held)
//   ENDGAME (verify marker in LAST assistant turn)   -> medium
//
// Oracle: DETECTION LOGGED ONLY (oracle_detected), never applied — control
// authority removed pending out-of-sample lead-time evidence. Fixes from review:
// filter-then-slice baseline with full 12+3 qualifying rows, per-line parse
// resilience, per-run session file, no zero-fabrication (proxy side), rising-edge
// hold arming, detection/application separation. Decisions log written per turn
// for post-hoc joins and the total-generated-tokens metric.

import * as fs from "node:fs";

const TELEMETRY =
  process.env.ORACLE_TELEMETRY ||
  "./oracle-telemetry.jsonl";
const DECISIONS =
  process.env.CONTROLLER_DECISIONS ||
  "./controller-decisions.jsonl";
const RANDOMIZE = process.env.CONTROLLER_RANDOMIZE === "1";
const ORACLE_WINDOW = 3;
const ORACLE_BASELINE = 12;
const ORACLE_DRIFT = 0.15;

const FAILURE_PATTERNS: RegExp[] = [
  /exit (?:code|status)[ :=]+[1-9]/,
  /traceback \(most recent call last\)/,
  /command not found/,
  /no such file/,
  /assertionerror/,
  /is not recognized/,
  /cannot find module/,
  /^fatal:/m,
  /\b[1-9]\d* failed\b/,
];
const WINDOW = 4;
const TRIGGER = 2;
const ESCALATE_HOLD = 3;
const WRITE_TOOLS = [
  '"name":"edit"',
  '"name": "edit"',
  '"name":"write"',
  '"name": "write"',
  '"name":"multiedit"',
  '"name": "multiedit"',
];
const ENDGAME_MARKERS = ['vitest run packages/the target module"', "npm test", "git commit", "tsc -b"];
const PREMISE_MARKERS = ["premise verdict", "premise-verdict", "premise check:"];

let holdRemaining = 0;
let prevFailures = 0;
let seq = 0;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("\n");
  }
  return "";
}

function oracleDetect(): { detected: boolean; recent: number | null; base: number | null } {
  try {
    const rows: any[] = [];
    for (const line of fs.readFileSync(TELEMETRY, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (
          typeof r.acceptance === "number" &&
          typeof r.draft_accepted === "number" &&
          r.draft_n >= 4
        )
          rows.push(r);
      } catch {}
    }
    // Filter FIRST, then require the full qualifying sample (review bug #1).
    const need = ORACLE_BASELINE + ORACLE_WINDOW;
    if (rows.length < need) return { detected: false, recent: null, base: null };
    const tail = rows.slice(-need);
    const recentRows = tail.slice(-ORACLE_WINDOW);
    const baseRows = tail.slice(0, ORACLE_BASELINE);
    const mean = (xs: any[]) => xs.reduce((a, r) => a + r.acceptance, 0) / xs.length;
    const recent = mean(recentRows);
    const base = mean(baseRows);
    return { detected: base - recent >= ORACLE_DRIFT, recent, base };
  } catch {
    return { detected: false, recent: null, base: null };
  }
}

export default function (pi: any) {
  pi.on("before_provider_request", (event: any) => {
    const payload = event?.payload;
    if (!payload || !Array.isArray(payload.messages)) return;
    const msgs = payload.messages;
    seq += 1;

    const assistants = msgs.filter((m: any) => m?.role === "assistant");
    const allAssistantText = assistants.map((m: any) => textOf(m.content)).join("\n");
    const allAssistantLower = allAssistantText.toLowerCase();
    const lastAssistantText = assistants.length
      ? textOf(assistants[assistants.length - 1].content)
      : "";
    const wrote = WRITE_TOOLS.some((w) => allAssistantText.includes(w));
    const premiseDone = PREMISE_MARKERS.some((w) => allAssistantLower.includes(w));
    const endgame = ENDGAME_MARKERS.some((w) => lastAssistantText.includes(w));

    let failures = 0;
    for (const m of msgs.filter((x: any) => x?.role === "user").slice(-WINDOW)) {
      const t = textOf(m.content).toLowerCase();
      const blocks = t.includes("<tool_response>") ? t.split("<tool_response>").slice(1) : [t];
      for (const b of blocks) if (FAILURE_PATTERNS.some((re) => re.test(b))) failures += 1;
    }
    const lastTwo = assistants.slice(-2).map((m: any) => {
      const t = textOf(m.content);
      const i = t.indexOf("<tool_call>");
      return i >= 0 ? t.slice(i) : "";
    });
    const repeated = lastTwo.length === 2 && lastTwo[0] !== "" && lastTwo[0] === lastTwo[1];

    const phase = !wrote
      ? premiseDone
        ? "analysis-recon"
        : "analysis-pregate"
      : endgame
        ? "endgame"
        : "implement";

    // Rising-edge arming only (review bug #6): arm when failures newly cross the
    // trigger while no hold is active; never re-arm mid-hold.
    const rising = failures >= TRIGGER && prevFailures < TRIGGER;
    if (phase === "implement" && holdRemaining === 0 && (rising || repeated)) {
      holdRemaining = ESCALATE_HOLD;
    }
    prevFailures = failures;

    let effort: string;
    let randomized = false;
    if (holdRemaining > 0) {
      effort = "medium";
      holdRemaining -= 1;
    } else if (phase === "analysis-pregate" || phase === "endgame") effort = "medium";
    else if (phase === "analysis-recon") effort = "low";
    else if (failures >= 1) effort = "low";
    else effort = "off";

    // Causal-admissibility mode: randomize effort on eligible clean implement
    // turns (safety holds/failures still override above). Assignment logged.
    if (
      RANDOMIZE &&
      phase === "implement" &&
      holdRemaining === 0 &&
      failures === 0 &&
      !repeated
    ) {
      const arms = ["off", "low", "medium"];
      effort = arms[Math.floor(Math.random() * arms.length)];
      randomized = true;
    }

    const oracle = oracleDetect(); // telemetry only — no control authority (review Q1)

    const decision = {
      seq,
      ts: Date.now(),
      phase,
      effort,
      failures,
      repeated,
      hold: holdRemaining,
      randomized,
      oracle_detected: oracle.detected,
      oracle_recent: oracle.recent,
      oracle_base: oracle.base,
    };
    try {
      fs.appendFileSync(DECISIONS, JSON.stringify(decision) + "\n");
    } catch {}
    console.log(
      `[escalation-v7] phase=${phase} effort=${effort} failures=${failures} repeated=${repeated} hold=${holdRemaining} ` +
        `oracle_detected=${oracle.detected}${oracle.recent !== null ? ` (${oracle.recent.toFixed(2)}/${oracle.base!.toFixed(2)})` : ""}`,
    );
    payload.chat_template_kwargs =
      effort === "off"
        ? { enable_thinking: false, preserve_thinking: false }
        : { enable_thinking: true, preserve_thinking: false, reasoning_effort: effort };
    return payload;
  });
}
