import type { TrendingDigest } from '../types';
import { hasForeignLetters, stripThinkTags } from './ai-summarizer';

const AI_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';

export interface PortfolioProject {
  id: string;
  /** One line: what it is, the stack, and what it currently needs. */
  description: string;
}

/**
 * Parse the optional PORTFOLIO_PROJECTS env value, one "id: description" per line.
 * Like PRIORITY_KEYWORDS the list is intentionally NOT in the source: this repo is
 * public, and the list names internal projects and what each one needs.
 * Empty/undefined => [] => the digest goes out without the portfolio section.
 */
export function parsePortfolioProjects(raw: string | undefined): PortfolioProject[] {
  return (raw ?? '').split('\n').flatMap((line) => {
    const cut = line.indexOf(':');
    const id = line.slice(0, cut).trim();
    const description = line.slice(cut + 1).trim();
    return cut > 0 && id && description ? [{ id, description }] : [];
  });
}

/** Domains whose mailboxes may see internal project names and needs. */
export const INTERNAL_DOMAINS = ['glossgo.com', 'softween.com', 'getfund.space'] as const;

/** True only when every address in the (possibly comma-separated) field is internal. */
export function isInternalRecipient(to: string): boolean {
  const addrs = to.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (addrs.length === 0) return false;
  return addrs.every((a) => {
    const m = a.match(/^[^\s@<>,]+@([^\s@<>,]+)$/);
    return !!m && (INTERNAL_DOMAINS as readonly string[]).includes(m[1]);
  });
}

export interface PortfolioMatch {
  repo: string;
  projectId: string;
  projectLabel: string;
  use: string;
  url: string;
}

export const MAX_MATCHES = 5;
export const MAX_USE_CHARS = 200;
const AI_TIMEOUT_MS = 30_000;
const MAX_CANDIDATES = 45;

const BLOCKED = /jail-?break|nsfw|porn|hentai|uncensor|erotic|\bxxx\b|\bgoon/i;

/** True when the repo name or description signals jailbreak/NSFW content. */
export function isBlockedRepo(fullName: string, description: string): boolean {
  return BLOCKED.test(`${fullName} ${description}`);
}

interface Candidate {
  fullName: string;
  description: string;
  url: string;
}

export function collectCandidates(digest: TrendingDigest): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const repo of [...digest.daily, ...digest.weekly, ...digest.monthly]) {
    if (seen.has(repo.fullName)) continue;
    seen.add(repo.fullName);
    const description = repo.description || repo.aiSummary?.summary || '';
    if (isBlockedRepo(repo.fullName, description)) continue;
    out.push({ fullName: repo.fullName, description: description.slice(0, 160), url: repo.url });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

const SYSTEM_PROMPT = `Sen bir yazilim portfoyu icin teknik danismansin. Sana proje listesi ve bugunku GitHub Trending repo listesi verilecek.
Gorev: Listedeki repolardan, projelerden birine SOMUT ve dogrudan faydasi olanlari sec (en fazla 5). Belirsiz, genel veya zorlama eslesme yazma; uygun repo yoksa bos liste dondur.
Kurallar:
- "repo" listedeki owner/name ile birebir ayni olmali.
- "project" proje listesindeki id olmali.
- "use" tek bir Turkce cumle (en fazla 200 karakter): repo o projede tam olarak ne ise yarar. Teknik terimler Ingilizce kalabilir.
Yalnizca gecerli JSON dizisi dondur, markdown yok, aciklama yok:
[{"repo":"owner/name","project":"id","use":"..."}]`;

export function buildPortfolioPrompt(candidates: Candidate[], projects: PortfolioProject[]): string {
  const projectLines = projects.map((p) => `- ${p.id}: ${p.description}`).join('\n');
  const repos = candidates.map((c) => `- ${c.fullName}: ${c.description}`).join('\n');
  return `PROJELER:\n${projectLines}\n\nBUGUNUN REPOLARI:\n${repos}`;
}

/** Parses and validates the model output; invalid items are dropped, result capped. */
export function parsePortfolioResponse(
  text: string,
  candidates: Candidate[],
  projects: PortfolioProject[],
): PortfolioMatch[] | null {
  try {
    const cleaned = stripThinkTags(text);
    const m = cleaned.match(/\[[\s\S]*\]/);
    if (!m) return null;
    const parsed: unknown = JSON.parse(m[0]);
    if (!Array.isArray(parsed)) return null;

    const byName = new Map(candidates.map((c) => [c.fullName.toLowerCase(), c]));
    const projectIds = new Set(projects.map((p) => p.id));
    const usedRepos = new Set<string>();
    const out: PortfolioMatch[] = [];

    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const { repo, project, use } = item as Record<string, unknown>;
      if (typeof repo !== 'string' || typeof project !== 'string' || typeof use !== 'string') continue;
      const cand = byName.get(repo.trim().toLowerCase());
      const projectId = project.trim();
      const useText = use.trim();
      if (!cand || !projectIds.has(projectId) || useText === '' || useText.length > MAX_USE_CHARS || hasForeignLetters(useText)) continue;
      if (usedRepos.has(cand.fullName)) continue;
      usedRepos.add(cand.fullName);
      out.push({ repo: cand.fullName, projectId, projectLabel: projectId, use: useText, url: cand.url });
      if (out.length >= MAX_MATCHES) break;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Picks up to 5 trending repos concretely useful to a portfolio project.
 * Returns null on any failure, timeout or empty result so the digest still
 * ships without the section (same contract as generateExecutiveSummary).
 */
export async function generatePortfolioMatches(
  ai: Ai,
  digest: TrendingDigest,
  projects: PortfolioProject[],
): Promise<PortfolioMatch[] | null> {
  if (projects.length === 0) {
    console.log('[portfolio] PORTFOLIO_PROJECTS is not set, no section');
    return null;
  }
  const candidates = collectCandidates(digest);
  if (candidates.length === 0) return null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = ai.run(AI_MODEL, {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildPortfolioPrompt(candidates, projects) },
      ],
      max_tokens: 900,
      temperature: 0.2,
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), AI_TIMEOUT_MS);
    });
    const response = await Promise.race([call, timeout]);
    const text = (response as { response?: string }).response ?? '';
    const parsed = parsePortfolioResponse(text, candidates, projects);
    if (!parsed || parsed.length === 0) {
      console.log(`[portfolio] No usable matches, reply of ${text.length} characters`);
      return null;
    }
    return parsed;
  } catch (err) {
    console.error(`[portfolio] Error: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
