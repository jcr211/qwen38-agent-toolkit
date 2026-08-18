# GPTQ→NVFP4 requant v1 — full chain + null result (2026-08-16)

MR-GPTQ salvage path (arXiv 2509.23202: rotations hurt NVFP4 — dead; salvage = plain
GPTQ): llm-compressor 0.13.0 (WSL2 py3.12/uv, 94GB), plain GPTQ + actorder=weight,
NVFP4, 512×2048 open_platypus calibration, ~35 min on the 5090. 53GB BF16 →
18GB safetensors → 19.65GB GGUF via **PR #27161** applied to pinned upstream
`4df29be` (fork conversion tree had drifted; patch applied clean, worked first try).

## Chain incidents (all fixed, reproducible)
1. WSL py3.14 breaks llm-compressor deps (annotation semantics) → uv + py3.12 venv.
2. Bare WSL: no pip/gcc/libc-dev → python3.14-venv, build-essential installed.
3. **`AutoModelForCausalLM` silently drops the MTP head (15 tensors) and vision tower
   (333 tensors)** — checkpoint is `Qwen3_5ForConditionalGeneration`; the CausalLM
   load strips them and llm-compressor saves the stripped config. Caught by GGUF
   tensor census (0× blk.64). Fix: source-level graft — copy the 15 BF16 `mtp.*`
   tensors from the original checkpoint as a second shard + index, reconvert;
   converter maps them to blk.64 (incl. nextn.eh_proj) via its own tested path.
4. Artifact needs the modern NVFP4 scale-tensor GGUF layout — served on the TQ
   build; b10430 compatibility untested.

## Results
Smoke: loads, MTP draft ctx 346.97 MiB, coherent, acceptance 0.662, 122.3 tok/s.

Tier-1 toolcall (qwen3-off, N=2×400), served identically to the standing quant
(TQ binary, q8K+turbo3V) so **quant is the only variable**:

| config | parseable | name | exact args |
|---|---|---|---|
| standing unsloth (tq-gauntlet ×2) | 0.995 / 0.995 | 0.9225 / 0.9225 | 0.845 / 0.860 |
| **GPTQ v1 (×2)** | 0.9975 / 0.995 | 0.8925 / 0.9025 | 0.840 / 0.830 |

**Verdict (revised): no accuracy gain, but SIZE WIN AT PARITY.** File sizes:
standing 23.17 GB / Hybrid 21.98 GB / **GPTQ v1 19.65 GB** — 15% smaller than the
daily driver. The 3.5GB stacks with turbo3's KV savings toward long-context
headroom on 32GB. **McNemar (800 paired trials, same cases): the name-accuracy
regression is REAL — p=0.031 (49 vs 29 discordant favoring standing); exact-args
p=0.198 and parseable p=1.0 are ties.** Net: −2.5pp name (significant) for −15%
size — a long-context niche trade, not a daily-driver profile. **Depth screen is
the remaining gate for the niche**: this artifact's GDN projections are 4-bit
(the community-flagged long-context risk) and the size win's whole value is long
context. v2 decomposes whether the regression is attention-precision or GPTQ.

## Attribution caveat → v2 design
v1 quantized **attention (full + GDN projections) to NVFP4**; the standing quant
keeps attention at Q8. The screens therefore compared GPTQ-weights+A4-attention vs
RTN-weights+Q8-attention — the attention precision drop plausibly masks any GPTQ
gain. **v2 (queued): GPTQ only the MLP of layers 0–55** (standing quant's exact
layout), convert, then llama-quantize the BF16 attention to Q8_0 (esatapedico
HIGHEST-tier pattern). GPTQ-vs-RTN becomes the only delta. Further arms if v2 also
nulls: SmoothQuant+GPTQ, 512×8192 calibration, agentic/code calibration corpus.

## Deployment state
`custom/qwen3.8-27b-gptq-nvfp4@tqv3` — llama-swap entry, OFF BY DEFAULT.
Adoption path exists (smallest quant at parity): gated on McNemar-paired Tier-1
N≥2 + depth screen. v2 (MLP-only) decomposes how much of the −2.5pp name trend
is the attention-precision cost vs GPTQ itself.

## v2 decomposition result (2026-08-17) — hypothesis FLIPPED

v2 (GPTQ MLP-only + Q8 attention, 23GB, standing layout, screened on direct TQ
server at c=32768): parse 0.99/0.995, name 0.8925/0.905, exact 0.8125/0.8225.
McNemar vs standing (same binary+KV): name p=0.034, exact p=0.007 — v2 regresses
on BOTH, same magnitude as v1. **Restoring attention precision recovered
nothing: the deficit comes from the GPTQ'd MLP (or the GPTQ recipe), not
attention.** v2 has no size advantage → strictly dominated → DEAD.

Lead suspect is now the calibration corpus (open_platypus Q&A prose vs our
agentic/code workload) — shared by both arms. One cheap arm remains if the
quant line reopens: agentic-corpus calibration. Otherwise: GPTQ line CLOSED —
v1 keeps its only-262K-capable niche pending the (overnight-slotted) depth
screen; standing quant remains daily driver. Serving-path caveat: v2 screens
ran direct :8081, baselines via llama-swap — deemed benign for 400 short cases.


## Depth screen verdict (2026-08-17 evening) — NICHE DEAD, LINE CLOSED

GPTQ v1 @131K pad, hashline-low, N=200 paired vs standing (same TQ binary,
q8K+turbo3V serving): **clean-apply 0.28 vs 0.60, byte-exact 0.245 vs 0.55.**
Long-context quality does not degrade, it collapses (>2x failure rate). The
community warning (4-bit linear-attention projections) is CONFIRMED on our
artifact; v1 was the only arm with 4-bit attention and the only arm to collapse.
The 262K niche was v1's entire remaining value: **GPTQ v1 is dead for all uses.**

Final line status: GPTQ->NVFP4 on this model = short-context parity at smaller
size, real Tier-1 regression, catastrophic depth collapse with 4-bit attention.
Publishable as a community PSA. Optional future arm (not queued): depth-screen
v2-q8lift (Q8 attention + GPTQ MLP) to isolate whether GPTQ'd MLP alone
survives depth. 262K ambitions move to: standing quant + turbo3 K+V (needs its
own K-quant gauntlet).
