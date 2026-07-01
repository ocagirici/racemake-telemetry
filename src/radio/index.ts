import type { CornerDetection } from "../corners.ts";
import type { LossAnalysis } from "../compare.ts";
import { buildFindings, type RadioFindings } from "./findings.ts";
import { renderTemplate } from "./template.ts";
import { validateGrounding, type GroundingResult } from "./grounding.ts";
import { phraseWithLLM } from "./llm.ts";

export type RadioSource = "template" | "llm";

export interface RadioResult {
  readonly call: string;
  readonly source: RadioSource;
  readonly findings: RadioFindings;
  /** null on the pure-template path (nothing to validate); set when the LLM ran. */
  readonly grounding: GroundingResult | null;
  /** present only when the LLM path was tried but rejected/failed. */
  readonly llmRejected?: {
    readonly text: string | null;
    readonly reason: "ungrounded" | "error";
    readonly grounding: GroundingResult | null;
  };
}

/**
 * radioCall(): build findings, always compute the deterministic template, and —
 * if ANTHROPIC_API_KEY is set — try the LLM phrasing, keep it only if it passes
 * grounding, otherwise fall back to the template. The template path never emits
 * an ungrounded number, so it needs no validation.
 */
export async function radioCall(loss: LossAnalysis, detection: CornerDetection): Promise<RadioResult> {
  const findings = buildFindings(loss, detection);
  const template = renderTemplate(findings);

  if (!process.env.ANTHROPIC_API_KEY) {
    return { call: template, source: "template", findings, grounding: null };
  }

  try {
    const llmText = await phraseWithLLM(findings);
    const grounding = validateGrounding(llmText, findings);
    if (grounding.grounded) {
      return { call: llmText, source: "llm", findings, grounding };
    }
    return {
      call: template,
      source: "template",
      findings,
      grounding: null,
      llmRejected: { text: llmText, reason: "ungrounded", grounding },
    };
  } catch {
    return {
      call: template,
      source: "template",
      findings,
      grounding: null,
      llmRejected: { text: null, reason: "error", grounding: null },
    };
  }
}
