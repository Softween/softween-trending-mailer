import type { EnrichedRepo, TrendingRepo, RepoSummary } from '../types';
import { getStoredSummaries } from './db';

const AI_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';

/** First try plus one retry; a retry after an unusable reply is a repair request. */
const MAX_ATTEMPTS = 2;

/** Part of the template older snapshots carry in place of an analysis. */
const LEGACY_FALLBACK_TEXT = 'yildiza ulasarak buyuk ilgi gormus';

export const PERIOD_TR: Record<string, string> = {
  today: 'bugün',
  'this week': 'bu hafta',
  'this month': 'bu ay',
};

const SYSTEM_PROMPT = `You are an expert software engineer who analyzes GitHub repos and writes Turkish summaries.
Technical terms (framework, API, library, runtime, model etc.) should stay in English.

Rules:
- Explain WHAT the repo does, HOW it works, and WHY it matters
- Give technical detail, not surface-level descriptions
- "summary" must be at least 3 sentences in Turkish
- Write whole sentences in Turkish and only in the Latin alphabet; write Chinese, Japanese, Korean or Cyrillic names in Latin letters
- "targetAudience" must be specific (not just "Python developers")
- "highlights" must be real technical features (not star counts), written in Turkish
- "usageExample" must be a concrete, real-world scenario showing WHERE and HOW someone would use this project. Be specific — mention a job role, a task, and the benefit. Write 2-3 sentences in Turkish.
- "category" must be exactly ONE of: "AI/ML", "Web Dev", "DevOps", "Mobile", "Data", "Security", "CLI Tool", "Finance", "Game", "Education", "Other"

Respond with ONLY valid JSON, no markdown, no explanation:
{"summary":"3-4 sentence detailed Turkish summary","targetAudience":"specific target audience in Turkish","highlights":["technical feature 1","technical feature 2","technical feature 3"],"usageExample":"2-3 sentence concrete usage scenario in Turkish","category":"exactly one category from the list"}`;

export function buildUserPrompt(repo: TrendingRepo, readme: string | null): string {
  const readmeSection = readme
    ? `\n\nREADME icerigi:\n${readme}`
    : '';

  return `Bu GitHub reposunu detayli analiz et:

Repo: ${repo.fullName}
Aciklama: ${repo.description || 'Aciklama yok'}
Programlama Dili: ${repo.language || 'Belirtilmemis'}
Toplam Yildiz: ${repo.stars.toLocaleString()}
Trend: ${repo.periodStars.toLocaleString()} yeni yildiz (${repo.periodLabel})
${readmeSection}`;
}

export function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** End of the JSON object that opens at `start`, or -1. Braces inside strings do not count. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Letters of a script Turkish text does not use. Greek passes: names and formulas carry it (π, λ). */
const FOREIGN_LETTER = /(?=\p{L})[^\p{Script=Latin}\p{Script=Greek}\p{Script=Common}]/u;

/** The model at times slips into Japanese, Chinese or another script in the middle of a sentence. */
export function hasForeignLetters(text: string): boolean {
  return FOREIGN_LETTER.test(text);
}

function schemaError(parsed: Record<string, unknown>): string | null {
  if (typeof parsed.summary !== 'string' || parsed.summary.trim() === '') {
    return '"summary" must be a non-empty string';
  }
  // An empty targetAudience is what marks fallbackSummary, so a real analysis must have one.
  if (typeof parsed.targetAudience !== 'string' || parsed.targetAudience.trim() === '') {
    return '"targetAudience" must be a non-empty string';
  }
  if (!Array.isArray(parsed.highlights) || !parsed.highlights.every((h: unknown) => typeof h === 'string')) {
    return '"highlights" must be an array of strings';
  }
  if (hasForeignLetters(JSON.stringify(parsed))) {
    return 'the text must be Turkish in the Latin alphabet, without letters of another script';
  }
  return null;
}

/** The last object in the reply that fits the schema, or the reason there is none. */
function readReply(text: string): RepoSummary | string {
  const cleaned = stripThinkTags(text);
  let reason = 'no JSON object in the reply';

  for (let start = cleaned.length - 1; start >= 0; start--) {
    if (cleaned[start] !== '{') continue;
    const end = objectEnd(cleaned, start);
    if (end === -1) {
      reason = 'the JSON object is not closed';
      continue;
    }
    try {
      const parsed = JSON.parse(cleaned.slice(start, end)) as Record<string, unknown>;
      const error = schemaError(parsed);
      if (!error) {
        // usageExample and category are optional from AI — empty string if missing
        return {
          ...parsed,
          usageExample: typeof parsed.usageExample === 'string' ? parsed.usageExample : '',
          category: typeof parsed.category === 'string' ? parsed.category : '',
        } as RepoSummary;
      }
      reason = error;
    } catch (err) {
      reason = shortError(err);
    }
  }
  return reason;
}

export function parseSummaryResponse(text: string): RepoSummary | null {
  const result = readReply(text);
  return typeof result === 'string' ? null : result;
}

function shortError(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}

/** Last resort. The empty targetAudience tells the email and the website that this is not an AI analysis. */
export function fallbackSummary(repo: TrendingRepo): RepoSummary {
  const period = PERIOD_TR[repo.periodLabel];
  const trend = period && repo.periodStars > 0
    ? `; ${period} ${repo.periodStars.toLocaleString('tr-TR')} yeni yıldız aldı`
    : '';
  return {
    summary: `${repo.fullName} için Türkçe analiz şu an hazır değil. Projenin toplam ${repo.stars.toLocaleString('tr-TR')} yıldızı var${trend}.`,
    targetAudience: '',
    highlights: [],
    usageExample: '',
    category: '',
  };
}

/** What the repo does, for other prompts: the analysis, or the description when there is none. */
export function repoText(repo: EnrichedRepo): string {
  return (repo.aiSummary?.targetAudience && repo.aiSummary.summary) || repo.description;
}

async function lastRealSummary(db: D1Database, repo: TrendingRepo): Promise<RepoSummary | null> {
  try {
    for (const stored of await getStoredSummaries(db, repo.fullName)) {
      const summary = parseSummaryResponse(stored);
      if (summary && !summary.summary.includes(LEGACY_FALLBACK_TEXT)) return summary;
    }
  } catch (err) {
    console.error(`[ai] Stored summary lookup failed for ${repo.fullName}: ${shortError(err)}`);
  }
  return null;
}

export async function summarizeRepo(
  ai: Ai,
  db: D1Database,
  repo: TrendingRepo,
  readme: string | null,
): Promise<RepoSummary> {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: buildUserPrompt(repo, readme) },
  ];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let text: string;
    try {
      const response = await ai.run(AI_MODEL, { messages: [...messages], max_tokens: 700, temperature: 0.4 });
      // Typed as a string, but Workers AI can hand back JSON output already parsed.
      const raw = (response as { response?: unknown }).response ?? '';
      text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    } catch (err) {
      console.error(`[ai] ${repo.fullName} attempt ${attempt} failed (call): ${shortError(err)}`);
      continue;
    }

    const result = readReply(text);
    if (typeof result !== 'string') return result;
    console.error(`[ai] ${repo.fullName} attempt ${attempt} failed (parse): ${result}`);
    messages.push(
      { role: 'assistant', content: text },
      {
        role: 'user',
        content: `Your reply could not be used: ${result}. Send the complete analysis again as ONLY one valid JSON object with the same keys, a little shorter, no text around it.`,
      },
    );
  }

  const stored = await lastRealSummary(db, repo);
  console.log(`[ai] ${repo.fullName}: ${stored ? 'reused the last stored analysis' : 'no analysis, wrote the fallback text'}`);
  return stored ?? fallbackSummary(repo);
}

export async function summarizeReposBatch(
  ai: Ai,
  db: D1Database,
  repos: Array<{ repo: TrendingRepo; readme: string | null }>,
  concurrency: number = 5,
): Promise<Map<string, RepoSummary>> {
  const results = new Map<string, RepoSummary>();

  for (let i = 0; i < repos.length; i += concurrency) {
    const batch = repos.slice(i, i + concurrency);
    const batchResults = await Promise.allSettled(
      batch.map(async ({ repo, readme }) => {
        const summary = await summarizeRepo(ai, db, repo, readme);
        return { fullName: repo.fullName, summary };
      }),
    );

    for (const result of batchResults) {
      if (result.status === 'fulfilled') {
        results.set(result.value.fullName, result.value.summary);
      }
    }
  }

  return results;
}
