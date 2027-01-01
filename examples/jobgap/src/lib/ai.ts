/**
 * AI entry point for JobGap. Tries each configured provider in order.
 *
 *  - ollama:     local model, no quota and no expiry (default)
 *  - gemini:     cloud free tier, needs GEMINI_API_KEY
 *  - openrouter: cloud free models, needs OPENROUTER_API_KEY
 *
 * Every reply is validated with zod before it reaches a route.
 * match_score is NOT requested from the LLM; it is computed in route.ts.
 */

import { z } from "zod";
import { LearningStepSchema, MissingSkillSchema } from "./schema";
import type { JdForm } from "./jdSchema";
import { analyzeWithGemini, extractJdWithGemini, JD_EXTRACT_PROMPT } from "./gemini";

// ── Output schemas ────────────────────────────────────────────────────────

const AnalysisSchema = z.object({
  matched_skills: z.array(z.string()),
  missing_skills: z.array(MissingSkillSchema),
  learning_plan: z.array(LearningStepSchema),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

// Unlike JdFormSchema, every field may be empty: the image may not show it.
const JdExtractSchema = z.object({
  jobTitle: z.string(),
  company: z.string(),
  requirements: z.string(),
  description: z.string(),
  workingHours: z.string(),
  benefits: z.string(),
  otherInfo: z.string(),
});

// ── Errors ────────────────────────────────────────────────────────────────

/** Providers are configured but none of them could answer. */
export class AiBusyError extends Error {
  constructor() {
    super("All AI providers failed");
    this.name = "AiBusyError";
  }
}

/** No provider is usable until the developer fixes the setup. */
export class AiSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiSetupError";
  }
}

// ── Providers ─────────────────────────────────────────────────────────────

const PROVIDERS = ["ollama", "gemini", "openrouter"] as const;
type Provider = (typeof PROVIDERS)[number];

interface Image {
  base64: string;
  mimeType: string;
}

interface Task<T> {
  prompt: string;
  image?: Image;
  schema: z.ZodType<T>;
  gemini: () => Promise<unknown>;
}

/**
 * AI_PROVIDER is a comma-separated list, tried in order. When unset: Ollama
 * first, then each cloud provider that has a key.
 */
export function getProviders(): Provider[] {
  const raw = process.env.AI_PROVIDER?.trim();
  if (!raw) {
    return PROVIDERS.filter(
      (p) =>
        p === "ollama" ||
        (p === "gemini" && process.env.GEMINI_API_KEY) ||
        (p === "openrouter" && process.env.OPENROUTER_API_KEY)
    );
  }
  return raw.split(",").map((name) => {
    const provider = PROVIDERS.find((p) => p === name.trim().toLowerCase());
    if (!provider) {
      throw new AiSetupError(
        `Unknown AI_PROVIDER "${name.trim()}". Use: ${PROVIDERS.join(", ")}.`
      );
    }
    return provider;
  });
}

const OLLAMA_TIMEOUT_MS = 280_000; // local models on CPU can take minutes
const OPENROUTER_TIMEOUT_MS = 60_000;
const MIN_CONTEXT = 8192;
const MAX_CONTEXT = 32768;

/**
 * Ollama defaults to a 4k context on most machines and cuts off longer input,
 * so size it to the prompt (about 3 characters per token) plus room to answer.
 */
function contextFor(prompt: string): number {
  const needed = Math.ceil(prompt.length / 3) + 4096;
  return Math.min(MAX_CONTEXT, Math.max(MIN_CONTEXT, needed));
}

async function callOllama(task: Task<unknown>): Promise<unknown> {
  const baseUrl = (process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/+$/, "");
  const model = process.env.OLLAMA_MODEL || "gemma4";

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "user",
            content: task.prompt,
            ...(task.image && { images: [task.image.base64] }),
          },
        ],
        format: z.toJSONSchema(task.schema),
        stream: false,
        think: false,
        options: { temperature: 0, num_ctx: contextFor(task.prompt) },
      }),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") throw err;
    throw new AiSetupError(
      "Cannot reach Ollama. Install it from ollama.com and make sure it is running."
    );
  }

  if (res.status === 404) {
    throw new AiSetupError(`Ollama model "${model}" is not installed. Run: ollama pull ${model}`);
  }
  if (!res.ok) throw new Error(`Ollama responded with status ${res.status}`);

  const data = await res.json();
  return parseJson(data?.message?.content);
}

async function callOpenRouter(task: Task<unknown>): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new AiSetupError("OPENROUTER_API_KEY is not set");

  // No retry here: failed attempts also count toward the free daily quota.
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: process.env.OPENROUTER_MODEL || "openrouter/free",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: task.prompt },
            ...(task.image
              ? [
                  {
                    type: "image_url",
                    image_url: {
                      url: `data:${task.image.mimeType};base64,${task.image.base64}`,
                    },
                  },
                ]
              : []),
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "result", strict: true, schema: z.toJSONSchema(task.schema) },
      },
    }),
    signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`OpenRouter responded with status ${res.status}`);

  const data = await res.json();
  return parseJson(data?.choices?.[0]?.message?.content);
}

function callGemini(task: Task<unknown>): Promise<unknown> {
  if (!process.env.GEMINI_API_KEY) throw new AiSetupError("GEMINI_API_KEY is not set");
  return task.gemini();
}

const CALLS: Record<Provider, (task: Task<unknown>) => Promise<unknown>> = {
  ollama: callOllama,
  gemini: async (task) => callGemini(task),
  openrouter: callOpenRouter,
};

function parseJson(content: unknown): unknown {
  if (typeof content !== "string") throw new Error("AI reply has no text content");
  return JSON.parse(
    content
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
  );
}

async function run<T>(task: Task<T>): Promise<T> {
  const errors: unknown[] = [];
  for (const provider of getProviders()) {
    try {
      const result = task.schema.parse(await CALLS[provider](task));
      console.log(`[ai] answered by ${provider}`);
      return result;
    } catch (err) {
      console.warn(`[ai] ${provider} failed:`, err instanceof Error ? err.message : err);
      errors.push(err);
    }
  }
  if (errors.every((e) => e instanceof AiSetupError)) {
    throw new AiSetupError(errors.map((e) => (e as Error).message).join(" "));
  }
  throw new AiBusyError();
}

// ── Public API ────────────────────────────────────────────────────────────

export async function analyze(prompt: string): Promise<Analysis> {
  const result = await run({
    prompt,
    schema: AnalysisSchema,
    gemini: () => analyzeWithGemini(prompt),
  });
  return { ...result, learning_plan: result.learning_plan.slice(0, 5) };
}

export function extractJd(base64: string, mimeType: string): Promise<JdForm> {
  return run({
    prompt: JD_EXTRACT_PROMPT,
    image: { base64, mimeType },
    schema: JdExtractSchema,
    gemini: () => extractJdWithGemini(base64, mimeType),
  });
}
