# Qwen3.8-27B Agent Toolkit

Measured, tested levers for running Qwen3.8-27B as a local coding agent. Built
on one RTX 5090; everything here was validated with adversarial test suites,
paired statistics, and honest negative results (the run ledger is in `data/`).

**Headline numbers** (same task, same model, verified equal quality):

- Per-turn reasoning-effort control: **71.8 min → 29.6 min** on real repo tasks
- ~87% of an untuned agent's generated tokens are thinking; most of it buys nothing during code emission
- Conciseness control vector: **~23% fewer tokens at zero measured quality loss** (N=400 tool-call evals)

## 1. Effort controller proxy (works with ANY harness)

Qwen3.8 exposes a reasoning-effort ladder (`off / low / medium / xhigh`) via
`chat_template_kwargs`. Almost nothing sets it per-turn. `effort-proxy.mjs` is a
~150-line local proxy that does:

| phase (detected from the request itself) | effort |
|---|---|
| analysis, before a premise verdict | medium |
| analysis, evidence gathering | low |
| writing code, clean | **off** (zero thinking) |
| recent tool failure | low |
| repeated failures / repeated identical call | medium (3-turn hold) |
| test/verify endgame | medium |

### Install (2 minutes, no dependencies)

```bash
node effort-proxy.mjs
```

Then point your harness at `http://127.0.0.1:8096/v1` instead of your llama.cpp
/ llama-swap endpoint:

- **Cline / Roo**: Settings → API Provider → OpenAI Compatible → Base URL `http://127.0.0.1:8096/v1`
- **opencode**: set the provider `baseURL` to `http://127.0.0.1:8096/v1` in your config
- **pi / oh-my-pi**: set the model `baseUrl` in `models.yml` (or use `extensions/omp-escalation.ts` natively via `-e`)
- **aider**: `--openai-api-base http://127.0.0.1:8096/v1`
- anything else that speaks OpenAI-compatible with a custom base URL

Env config: `EFFORT_UPSTREAM` (default `http://127.0.0.1:8080`), `EFFORT_PORT`
(8096), `EFFORT_LOG=decisions.jsonl` for telemetry, `EFFORT_DISABLE=1` for
pass-through A/B testing.

Serving requirements: llama.cpp (or llama-swap) serving Qwen3.8-27B. The proxy
only touches `chat_template_kwargs`, so any llama.cpp new enough to serve the
model works. Tip from our ledger: log the effort level on every request and
read it back — config lies, telemetry doesn't.

### Getting the most from it

The controller detects the analysis→implementation transition from your
agent's own tool calls. Two prompt-level boosters (optional):

- Ask your agent to state a `PREMISE VERDICT:` line early (1-3 sentences on
  whether the task's premise holds) — this unlocks the cheap evidence-gathering
  rung sooner.
- The zero-thinking rung is safe for structured emission: we measured 99.8%
  tool-call parse success at `off` across 400 cases.

## 2. Conciseness control vector

`control-vectors/qwen38-27b-conciseness-v0.gguf` (1.3 MB) steers the model
toward shorter output at the activation level. First steering artifact we know
of for the Qwen3.8 hybrid (Gated DeltaNet) architecture.

```bash
# llama.cpp / llama-server — note: use a RELATIVE path (the FNAME:SCALE parser
# fights Windows drive colons)
llama-server ... --control-vector-scaled qwen38-27b-conciseness-v0.gguf:1.0
```

Measured dose-response (N=400 tool-call evals per scale):

| scale | effect |
|---|---|
| 1.0 | ~23% fewer tokens, quality parity (parse 98.75%, name/args within CI of baseline) |
| 2.0 | **breaks structured output** (parse 51.5%) — do not exceed ~1.0-1.5 |

Derivation recipe (repeng, ~60 contrastive pairs, CPU-only, <1 hr) in
`data/control-vector-results.md`.

## 3. Field notes worth stealing (data in `data/`)

- **Don't 4-bit your attention on hybrid models.** GPTQ→NVFP4 with 4-bit
  attention looked fine on short prompts and collapsed at 131K context
  (edit success 60% → 28%, N=200 paired). MLP tolerates 4-bit; attention doesn't.
- **`kv_unified=true` matters on hybrids.** Non-unified KV cost us a 13x prefill
  penalty in a raw-API harness (276s → 21.5s for a 26K prompt).
- **The effort ladder's formats interact.** `qwen3` text tool protocol is robust
  across all thinking modes; two other formats collapsed to ~34% parseable the
  moment thinking turned on.

## Methodology

Preregistered configs, isolated arena clones per run, adversarial falsifier
test suites, McNemar-paired N=400 screens, session-clustered statistics, and
every failure ledgered next to the wins (`data/controller-run-ledger.md`).
Numbers above are from real repo tasks on one machine — treat them as a case
study with unusually careful controls, not a universal benchmark.

## License

MIT. The control vector is a derivative work of Qwen3.8-27B (Apache-2.0).
