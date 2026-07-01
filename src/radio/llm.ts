import type { RadioFindings } from "./findings.ts";

/**
 * Optional LLM polish path. Sends the computed findings to Claude to phrase the
 * radio call in a natural race-engineer voice, then hands the result back to the
 * caller — which runs the grounding validator and falls back to the template if
 * anything can't be traced. The model only ever rephrases; it never sources a
 * number. If ANTHROPIC_API_KEY is unset, this is never called.
 *
 * Uses the official Anthropic SDK (@anthropic-ai/sdk) via dynamic import so the
 * template-only path has no hard dependency on it.
 *
 * Model: claude-haiku-4-5. Rephrasing a validated findings JSON into one
 * sentence is a trivial task, and we want `temperature: 0` for determinism —
 * which the Opus 4.7/4.8 / Sonnet 5 family rejects with a 400 (sampling params
 * were removed there). Correctness does not depend on the model regardless: the
 * grounding validator rejects any output whose numbers/corners don't trace to
 * the findings, so the worst case is a fall back to the template.
 */
export const LLM_MODEL = "claude-haiku-4-5";
export const LLM_TIMEOUT_MS = 10_000;

export async function phraseWithLLM(findings: RadioFindings): Promise<string> {
  // Dynamic import: the package is only needed on the key-present path.
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

  const system =
    "You are a Formula-style race engineer speaking to your driver over team radio. " +
    "You will be given a JSON object of computed findings from the last stint. " +
    "Phrase ONE short, natural radio call (2-4 sentences) coaching the driver on where they lost time. " +
    "Hard rules: use ONLY the corner IDs and numbers present in the JSON; never invent or re-round a value; " +
    "write numbers as digits, not words; do not add figures that are not in the JSON. " +
    "Speak only the radio call, no preamble.";

  const message = await client.messages.create(
    {
      model: LLM_MODEL,
      max_tokens: 400,
      temperature: 0, // deterministic rephrasing
      system,
      messages: [{ role: "user", content: JSON.stringify(findings) }],
    },
    { timeout: LLM_TIMEOUT_MS }, // don't let an endpoint hang on a stuck API call
  );

  return message.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
}
