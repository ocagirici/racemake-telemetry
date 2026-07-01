import type { RadioFindings } from "./findings.ts";

/**
 * Optional LLM polish path. Sends the computed findings to Claude to phrase the
 * radio call in a natural race-engineer voice, then hands the result back to the
 * caller — which runs the grounding validator and falls back to the template if
 * anything can't be traced. The model only ever rephrases; it never sources a
 * number. If ANTHROPIC_API_KEY is unset, this is never called.
 *
 * Uses the official Anthropic SDK (@anthropic-ai/sdk) via dynamic import so the
 * template-only path has no hard dependency on it. Model: claude-opus-4-8.
 */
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

  const message = await client.messages.create({
    model: "claude-opus-4-8",
    max_tokens: 400,
    system,
    messages: [{ role: "user", content: JSON.stringify(findings) }],
  });

  return message.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
}
