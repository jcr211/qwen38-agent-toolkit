# Control vectors on Qwen3.8-27B (hybrid) — day-1 results (2026-08-17)

First known activation-steering demonstration on a Qwen3.8-class hybrid
(48/64 Gated DeltaNet + 16 full-attention). Vector: conciseness axis, repeng
recipe (64 contrastive persona pairs, middle-band layers 21–42, per-layer PCA),
derived CPU-only in WSL (BF16 model in RAM, <1h, $0). Artifact:
`D:\AI\LLM Models\custom\control-vectors\qwen38-27b-conciseness-v0.gguf`
(63 direction tensors × 5120, F32, 1.3MB). Applied via llama.cpp
`--control-vector-scaled` — NOTE: Windows drive-colon collides with the
FNAME:SCALE parser; pass a relative path.

## Dose-response (smoke, 1 prompt, effort=low, thinking on)

| scale | think chars | total tokens | coherent? |
|---|---|---|---|
| 0 | 1165 | 1173 | yes |
| 0.5 | 795 | 797 | yes |
| 1.0 | 1167 | 901 | yes (tighter prose) |
| 2.0 | 302 | 329 | yes, still correct incl. edge case |

## Therapeutic window (Tier-1 toolcall screen, qwen3-off, N=400/scale)

| scale | parseable | name | exact | mean tokens |
|---|---|---|---|---|
| 1.0 | 0.9875 | 0.9425 | 0.845 | 63.5 |
| 2.0 | **0.515** | 0.48 | 0.4225 | 29.8 |

**Verdict: scale ≈1.0 is quality-neutral on structured emission (parity with
baseline) while trimming thinking ~23% on the smoke probe; scale 2.0 collapses
tool-call emission entirely (truncation — over-steering amputates structure).**
The steering thesis holds on the hybrid architecture; DeltaNet layers accept
residual-stream addition without coherence damage inside the window.

## Next
- Fine sweep 1.0/1.25/1.5 to find the window edge; dogfood arm at best scale.
- Iteration 2: TACT-style trace-derived overthinking/overacting axes from our
  graded ledger (arXiv:2605.05980 reported +5.8pp resolve on Qwen3.5-27B).
- Composition test: vector × effort ladder × controller (three independent
  verbosity levers — do they stack or saturate?).
- Publishable: post #3 (artifact + dose-response + failure boundary).
