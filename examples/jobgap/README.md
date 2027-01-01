# JobGap

**Skill-gap analyzer & application tracker for fresh graduates**

---

## Problem

Youth unemployment in Indonesia (age 15–24) stands at **16.89%** (BPS, Aug 2025).
Fresh graduates send many applications with little response and often don't know
which skills they lack for a specific job. JobGap helps them find the gap — and
close it.

---

## Features

| Feature | Description |
|---|---|
| **Skill Gap Analyzer** | Upload or paste your CV + a job description. The AI returns matched skills, missing skills with priority, and a learning plan (≤ 5 steps). Match score is computed server-side from the skill lists. |
| **Application Tracker** | Log every application (company, role, date, CV version, status). Change status inline. Delete rows. All data is stored in your browser's `localStorage`. |
| **Dashboard** | Overall response rate (responded + interview ÷ total) and a bar chart of response rate per CV version. |

Supports CVs written in **English or Indonesian**. UI is in English.

---

## Setup

### Prerequisites

- Node.js ≥ 18
- [Ollama](https://ollama.com) with the Gemma 4 model (free, runs on your machine, no key and no quota), or a cloud API key (see below)

### Steps

```bash
# 1. Clone and enter the project folder
git clone <repo-url>
cd jobgap

# 2. Install dependencies
npm install

# 3. Download the local AI model (default tag, just under 10 GB)
ollama pull gemma4
# Smaller machine: ollama pull gemma4:e2b, then set OLLAMA_MODEL=gemma4:e2b

# Optional: change provider or add a cloud fallback
cp .env.local.example .env.local

# 4. Start the dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

**No GPU?** Try it in Google Colab with [`notebooks/jobgap_colab.ipynb`](notebooks/jobgap_colab.ipynb).

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `AI_PROVIDER` | No | Comma-separated order, e.g. `ollama` or `gemini,openrouter`. Unset: Ollama, then each cloud provider with a key. |
| `OLLAMA_MODEL` | No | Local model (default: `gemma4`). It must support images for JD upload. |
| `OLLAMA_BASE_URL` | No | Ollama address (default: `http://localhost:11434`). |
| `GEMINI_API_KEY` | For Gemini | Google Gemini API key. Never commit this value. |
| `GEMINI_MODEL` | No | Primary model name (default: `gemini-3.5-flash-lite`). |
| `GEMINI_FALLBACK_MODEL` | No | Fallback model tried once if primary exhausts 3 retries. |
| `OPENROUTER_API_KEY` | For OpenRouter | OpenRouter API key. Never commit this value. |
| `OPENROUTER_MODEL` | No | Default: `openrouter/free`. |

All variables must be placed in `.env.local` (git-ignored).
They are only read server-side inside `lib/ai.ts` and `lib/gemini.ts`.

**Deploying (e.g. Vercel):** a hosted server cannot reach Ollama on your laptop, so set
`GEMINI_API_KEY` or `OPENROUTER_API_KEY` there. Cloud free tiers do have daily quotas.

**Privacy:** with Ollama the CV stays on your machine. Cloud providers receive the CV text, and
free tiers may use it to improve their products. Set `AI_PROVIDER=ollama` to never use the cloud.

---

## Architecture

```mermaid
flowchart TD
    Browser["Browser (Next.js client)"]

    subgraph Pages
        P1["/  —  Skill Gap Analyzer\napp/page.tsx"]
        P2["/tracker  —  Application Tracker\napp/tracker/page.tsx"]
    end

    subgraph Components
        AF["AnalyzerForm"]
        AR["AnalysisResult"]
        AppF["AppForm"]
        AppT["AppTable"]
        Dash["Dashboard"]
    end

    subgraph "Server (Next.js Route Handler)"
        API["/api/analyze\nroute.ts"]
    end

    subgraph Lib
        Schema["lib/schema.ts\n(zod types)"]
        Prompt["lib/prompt.ts\n(prompt builder)"]
        AiLib["lib/ai.ts\n(provider order + validation)"]
        GeminiLib["lib/gemini.ts\n(@google/genai + retry)"]
        Storage["lib/storage.ts\n(localStorage CRUD)"]
        Sample["lib/sample.ts\n(demo data)"]
    end

    Ollama["Ollama, local\n(Gemma 4, default)"]
    Gemini["Google Gemini API\n(optional fallback)"]
    OR["OpenRouter free models\n(optional fallback)"]
    LS["localStorage"]

    Browser --> P1
    Browser --> P2
    P1 --> AF
    P1 --> AR
    P2 --> AppF
    P2 --> AppT
    P2 --> Dash
    P1 -- "POST /api/analyze" --> API
    API --> Prompt
    API --> Schema
    API --> AiLib
    AiLib --> Ollama
    AiLib --> GeminiLib
    AiLib --> OR
    GeminiLib -- "retry + backoff" --> Gemini
    Gemini --> GeminiLib
    AppF --> Storage
    AppT --> Storage
    Dash --> Storage
    Storage --> LS
```

---

## Project Structure

```
jobgap/
├── src/
│   ├── app/
│   │   ├── layout.tsx          # Root layout + nav
│   │   ├── page.tsx            # Skill Gap Analyzer page
│   │   ├── tracker/
│   │   │   └── page.tsx        # Application Tracker page
│   │   └── api/
│   │       └── analyze/
│   │           └── route.ts    # AI server route
│   ├── components/
│   │   ├── AnalyzerForm.tsx
│   │   ├── AnalysisResult.tsx
│   │   ├── AppForm.tsx
│   │   ├── AppTable.tsx
│   │   └── Dashboard.tsx
│   ├── lib/
│   │   ├── schema.ts           # Zod schemas & TypeScript types
│   │   ├── prompt.ts           # Prompt builder
│   │   ├── ai.ts               # Provider order, Ollama + OpenRouter, validation
│   │   ├── gemini.ts           # @google/genai client, retry, fallback
│   │   ├── storage.ts          # localStorage helpers
│   │   └── sample.ts           # Demo CV + JD text
│   └── __tests__/
│       ├── schema.test.ts
│       ├── ai.test.ts
│       ├── gemini.test.ts
│       └── storage.test.ts
├── .env.local                  # API key (git-ignored)
└── README.md
```

---

## Running Tests

```bash
npm test
```

Main suites:

- `ai.test.ts`: provider order, Ollama/OpenRouter requests, fallback, setup errors
- `schema.test.ts` — zod `AnalyzeOutputSchema` (score range, priority enum, learning plan cap)
- `gemini.test.ts` — retry/backoff, 400 no-retry, fallback model, `GeminiBusyError`
- `storage.test.ts` — localStorage CRUD + response-rate logic
- `extract-cv.test.ts` — PDF/DOCX 400/422 validation + real DOCX fixture

---

## How IBM Bob Was Used

This project was built entirely through a conversation with **IBM Bob** (AI software engineer) using the *Agent* mode. Each task was handed off as a single focused instruction following the project's own rules:

| Session | Task given to Bob | Files touched |
|---|---|---|
| 1 | Scaffold the Next.js + TypeScript + Tailwind project, create placeholder files, verify `npm run dev` | `package.json`, all placeholder files, root layout |
| 2 | Implement zod schemas, Gemini prompt builder, and the `/api/analyze` route with retry logic | `lib/schema.ts`, `lib/prompt.ts`, `app/api/analyze/route.ts`, `__tests__/schema.test.ts` |
| 3 | Build the Analyzer UI — textareas, loading state, result view, error handling, "Try sample" button | `app/page.tsx`, `components/AnalyzerForm.tsx`, `components/AnalysisResult.tsx`, `lib/sample.ts` |
| 4 | Implement `localStorage` CRUD and the Application Tracker page with add-form and inline-edit table | `lib/storage.ts`, `lib/schema.ts`, `app/tracker/page.tsx`, `components/AppForm.tsx`, `components/AppTable.tsx` |
| 5 | Add dashboard summary — overall response rate stat + recharts bar chart per CV version | `components/Dashboard.tsx`, `app/tracker/page.tsx` |
| 6 | Write storage + response-rate tests; write this README | `__tests__/storage.test.ts`, `README.md` |

Bob was instructed to show a short plan before each implementation, touch only the files named in the task, and never rewrite whole files. The result is a fully working MVP delivered in six focused sessions with zero manual code edits.
