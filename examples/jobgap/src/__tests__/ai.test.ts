/** Unit tests for lib/ai.ts. fetch and lib/gemini are mocked; no real calls. */

import { analyze, extractJd, getProviders, AiBusyError, AiSetupError } from "@/lib/ai";
import { analyzeWithGemini } from "@/lib/gemini";

jest.mock("@/lib/gemini", () => ({
  JD_EXTRACT_PROMPT: "extract",
  analyzeWithGemini: jest.fn(),
  extractJdWithGemini: jest.fn(),
}));

const VALID = {
  matched_skills: ["React"],
  missing_skills: [{ skill: "Docker", priority: "high" }],
  learning_plan: [{ skill: "Docker", action: "Do it", resource_type: "video", est_hours: 4 }],
};
const JD = {
  jobTitle: "Dev", company: "", requirements: "React", description: "",
  workingHours: "", benefits: "", otherInfo: "",
};

const mockFetch = jest.fn();
const mockGemini = analyzeWithGemini as jest.Mock;
const OLD_ENV = process.env;

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const ollama = (content: unknown) =>
  reply({ message: { content: JSON.stringify(content) } });
const sentBody = (call = 0) => JSON.parse(mockFetch.mock.calls[call][1].body);

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  process.env = { ...OLD_ENV };
  for (const k of ["AI_PROVIDER", "GEMINI_API_KEY", "OPENROUTER_API_KEY",
    "OLLAMA_MODEL", "OLLAMA_BASE_URL", "OPENROUTER_MODEL"]) delete process.env[k];
});
afterAll(() => { process.env = OLD_ENV; });

describe("getProviders", () => {
  it("defaults to Ollama only, without any key", () => {
    expect(getProviders()).toEqual(["ollama"]);
  });
  it("adds cloud providers that have a key", () => {
    process.env.GEMINI_API_KEY = "k";
    process.env.OPENROUTER_API_KEY = "k";
    expect(getProviders()).toEqual(["ollama", "gemini", "openrouter"]);
  });
  it("follows the AI_PROVIDER order and rejects unknown names", () => {
    process.env.AI_PROVIDER = "gemini, ollama";
    expect(getProviders()).toEqual(["gemini", "ollama"]);
    process.env.AI_PROVIDER = "nope";
    expect(() => getProviders()).toThrow(AiSetupError);
  });
});

describe("Ollama", () => {
  it("sends the schema and a context size that fits the prompt", async () => {
    mockFetch.mockResolvedValueOnce(ollama(VALID));
    await expect(analyze("x".repeat(30000))).resolves.toEqual(VALID);
    const body = sentBody();
    expect(mockFetch.mock.calls[0][0]).toBe("http://localhost:11434/api/chat");
    expect(body.model).toBe("gemma4");
    expect(body.format.required).toContain("learning_plan");
    expect(body.options.num_ctx).toBe(14096);
  });
  it("sends the image as raw base64", async () => {
    mockFetch.mockResolvedValueOnce(ollama(JD));
    await expect(extractJd("QUJD", "image/png")).resolves.toEqual(JD);
    expect(sentBody().messages[0].images).toEqual(["QUJD"]);
  });
  it("caps the learning plan at 5 steps", async () => {
    const long = { ...VALID, learning_plan: Array(8).fill(VALID.learning_plan[0]) };
    mockFetch.mockResolvedValueOnce(ollama(long));
    expect((await analyze("p")).learning_plan).toHaveLength(5);
  });
  it("explains a stopped server and a missing model", async () => {
    mockFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(analyze("p")).rejects.toThrow(/Cannot reach Ollama/);
    mockFetch.mockResolvedValueOnce(reply({}, 404));
    await expect(analyze("p")).rejects.toThrow(/ollama pull gemma4/);
  });
});

describe("fallback", () => {
  it("uses Gemini when Ollama is unreachable", async () => {
    process.env.GEMINI_API_KEY = "k";
    mockFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    mockGemini.mockResolvedValueOnce(VALID);
    await expect(analyze("p")).resolves.toEqual(VALID);
  });
  it("moves on when a reply does not match the schema", async () => {
    process.env.GEMINI_API_KEY = "k";
    mockFetch.mockResolvedValueOnce(ollama({ matched_skills: "React" }));
    mockGemini.mockResolvedValueOnce(VALID);
    await expect(analyze("p")).resolves.toEqual(VALID);
  });
  it("sends OpenRouter a data URL and a JSON schema", async () => {
    process.env.AI_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "k";
    mockFetch.mockResolvedValueOnce(
      reply({ choices: [{ message: { content: JSON.stringify(JD) } }] })
    );
    await expect(extractJd("QUJD", "image/png")).resolves.toEqual(JD);
    const body = sentBody();
    expect(body.model).toBe("openrouter/free");
    expect(body.messages[0].content[1].image_url.url).toBe("data:image/png;base64,QUJD");
    expect(body.response_format.type).toBe("json_schema");
  });
  it("throws AiBusyError when a configured provider fails", async () => {
    process.env.GEMINI_API_KEY = "k";
    mockFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    mockGemini.mockRejectedValueOnce(new Error("429"));
    await expect(analyze("p")).rejects.toBeInstanceOf(AiBusyError);
  });
});
