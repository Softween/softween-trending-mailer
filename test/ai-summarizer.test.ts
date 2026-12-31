import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseSummaryResponse,
  stripThinkTags,
  fallbackSummary,
  buildUserPrompt,
  summarizeRepo,
} from '../src/lib/ai-summarizer';
import type { TrendingRepo } from '../src/types';

const makeRepo = (overrides: Partial<TrendingRepo> = {}): TrendingRepo => ({
  owner: 'test-owner',
  name: 'test-repo',
  fullName: 'test-owner/test-repo',
  description: 'A test repository',
  language: 'TypeScript',
  stars: 1500,
  forks: 200,
  periodStars: 300,
  periodLabel: 'today',
  url: 'https://github.com/test-owner/test-repo',
  ...overrides,
});

describe('parseSummaryResponse', () => {
  it('valid JSON returns RepoSummary', () => {
    const json = JSON.stringify({
      summary: 'Bu bir test ozeti.',
      targetAudience: 'TypeScript gelistiricileri',
      highlights: ['feature 1', 'feature 2', 'feature 3'],
    });
    const result = parseSummaryResponse(json);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe('Bu bir test ozeti.');
    expect(result!.targetAudience).toBe('TypeScript gelistiricileri');
    expect(result!.highlights).toEqual(['feature 1', 'feature 2', 'feature 3']);
  });

  it('JSON with think tags strips and parses correctly', () => {
    const json = `<think>Some internal reasoning here...</think>{"summary":"Ozet","targetAudience":"Hedef kitle","highlights":["a","b","c"]}`;
    const result = parseSummaryResponse(json);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe('Ozet');
  });

  it('invalid JSON returns null', () => {
    const result = parseSummaryResponse('this is not json at all');
    expect(result).toBeNull();
  });

  it('JSON with non-string highlights returns null', () => {
    const json = JSON.stringify({
      summary: 'Ozet',
      targetAudience: 'Kitle',
      highlights: [1, 2, 3],
    });
    const result = parseSummaryResponse(json);
    expect(result).toBeNull();
  });

  it('multiple JSON objects picks last one', () => {
    const first = JSON.stringify({
      summary: 'First',
      targetAudience: 'First audience',
      highlights: ['a'],
    });
    const second = JSON.stringify({
      summary: 'Second',
      targetAudience: 'Second audience',
      highlights: ['b'],
    });
    const text = `Some preamble ${first} more text ${second}`;
    const result = parseSummaryResponse(text);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe('Second');
  });

  it('empty string returns null', () => {
    const result = parseSummaryResponse('');
    expect(result).toBeNull();
  });

  it.each([
    ['a lone { in a string', 'Blok { ile baslar.', ''],
    ['{{x}} in a string', 'Sablonda {{x}} kullanilir.', ''],
    ['{{{x}}} in a string', 'Ham cikti icin {{{x}}} yazilir.', ''],
    ['{...} after the JSON', 'Ozet', '\nNot: {ornek} alani bos birakildi.'],
  ])('accepts %s', (_name, summary, trailer) => {
    const json = JSON.stringify({ summary, targetAudience: 'Kitle', highlights: ['a'] });
    expect(parseSummaryResponse(json + trailer)?.summary).toBe(summary);
  });

  it('skips a later object that does not fit the schema', () => {
    const json = JSON.stringify({ summary: 'Ozet', targetAudience: 'Kitle', highlights: ['a'] });
    expect(parseSummaryResponse(`{ onsoz ${json} {"note":"done"}`)?.summary).toBe('Ozet');
  });

  it('keeps escaped quotes inside strings', () => {
    const json = JSON.stringify({ summary: 'Cikti "{" olur.', targetAudience: 'Kitle', highlights: ['a'] });
    expect(parseSummaryResponse(json)?.summary).toBe('Cikti "{" olur.');
  });

  it('rejects an empty targetAudience, which marks the fallback text', () => {
    expect(parseSummaryResponse('{"summary":"Ozet","targetAudience":" ","highlights":[]}')).toBeNull();
  });

  const reply = { summary: 'Özet', targetAudience: 'Kitle', highlights: ['a'], usageExample: 'Örnek', category: 'AI/ML' };
  it.each([
    ['Japanese in the summary', { summary: 'Ajanlar bir briefに基づいて bir film yazar.' }],
    ['Chinese in the usage example', { usageExample: 'AI 角色合成台 ile poz üretir.' }],
    ['Korean in a highlight', { highlights: ['Sıfırdan 구현lenen algoritmalar'] }],
    ['Cyrillic in the audience', { targetAudience: 'MBТИ kullanan ekipler' }],
  ])('rejects %s', (_name, part) => {
    expect(parseSummaryResponse(JSON.stringify({ ...reply, ...part }))).toBeNull();
  });

  it('accepts Turkish letters, symbols, emoji and Greek', () => {
    const summary = 'İğne, şöför, âlem; “π RuView” → λ, 5 µm, 𝑥² ≤ 3 🚀 ™';
    expect(parseSummaryResponse(JSON.stringify({ ...reply, summary }))?.summary).toBe(summary);
  });
});

describe('stripThinkTags', () => {
  it('removes think tags and their content', () => {
    const input = '<think>internal reasoning</think>actual content';
    expect(stripThinkTags(input)).toBe('actual content');
  });

  it('no think tags returns same string trimmed', () => {
    const input = 'just plain text';
    expect(stripThinkTags(input)).toBe('just plain text');
  });

  it('removes multiple think tags', () => {
    const input = '<think>first</think>middle<think>second</think>end';
    expect(stripThinkTags(input)).toBe('middleend');
  });

  it('removes multiline think tags', () => {
    const input = '<think>\nline1\nline2\n</think>result';
    expect(stripThinkTags(input)).toBe('result');
  });
});

describe('fallbackSummary', () => {
  it.each([
    ['today', 'bugün'],
    ['this week', 'bu hafta'],
    ['this month', 'bu ay'],
  ])('writes plain Turkish for "%s"', (periodLabel, turkish) => {
    const result = fallbackSummary(makeRepo({ stars: 9341, periodStars: 1770, periodLabel }));
    expect(result.summary).toBe(
      `test-owner/test-repo için Türkçe analiz şu an hazır değil. Projenin toplam 9.341 yıldızı var; ${turkish} 1.770 yeni yıldız aldı.`,
    );
    expect(result.targetAudience).toBe('');
    expect(result.highlights).toEqual([]);
  });

  it('leaves the period out when it is unknown or has no new stars', () => {
    const expected = 'test-owner/test-repo için Türkçe analiz şu an hazır değil. Projenin toplam 1.500 yıldızı var.';
    expect(fallbackSummary(makeRepo({ periodLabel: '' })).summary).toBe(expected);
    expect(fallbackSummary(makeRepo({ periodStars: 0 })).summary).toBe(expected);
  });
});

describe('summarizeRepo', () => {
  const summaryJson = (summary: string) =>
    JSON.stringify({ summary, targetAudience: 'Kitle', highlights: ['a'], usageExample: 'Ornek', category: 'AI/ML' });
  const legacyFallback = JSON.stringify({
    summary: 'A test repository Proje 1,400 yildiza ulasarak buyuk ilgi gormus ve today icinde 90 yeni yildiz almis.',
    targetAudience: 'TypeScript ekosisteminde calisan gelistiriciler ve bu alanda cozum arayanlar',
    highlights: ['A test repository'],
    usageExample: '',
    category: '',
  });

  const fakeAi = () => {
    const run = vi.fn();
    return { run, ai: { run } as unknown as Ai };
  };
  const fakeDb = (stored: string[] = []) => {
    const bind = vi.fn(() => ({ all: async () => ({ results: stored.map((ai_summary) => ({ ai_summary })) }) }));
    return { bind, db: { prepare: () => ({ bind }) } as unknown as D1Database };
  };

  const errorLog = vi.spyOn(console, 'error');
  const logged = () => errorLog.mock.calls.flat().join('\n');
  beforeEach(() => {
    errorLog.mockReset();
    errorLog.mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.mocked(console.log).mockRestore());

  it('uses the first reply when it is valid', async () => {
    const { run, ai } = fakeAi();
    run.mockResolvedValueOnce({ response: summaryJson('Ilk') });
    expect((await summarizeRepo(ai, fakeDb().db, makeRepo(), null)).summary).toBe('Ilk');
    expect(run).toHaveBeenCalledTimes(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('accepts a reply that Workers AI already parsed into an object', async () => {
    const { run, ai } = fakeAi();
    run.mockResolvedValueOnce({ response: JSON.parse(summaryJson('Nesne')) });
    expect((await summarizeRepo(ai, fakeDb().db, makeRepo(), null)).summary).toBe('Nesne');
  });

  it('asks once more with the reason when the reply does not parse', async () => {
    const { run, ai } = fakeAi();
    const badReply = '{"summary":"Yarim kalan gizli metin';
    run.mockResolvedValueOnce({ response: badReply }).mockResolvedValueOnce({ response: summaryJson('Onarildi') });

    expect((await summarizeRepo(ai, fakeDb().db, makeRepo(), null)).summary).toBe('Onarildi');
    expect(run).toHaveBeenCalledTimes(2);
    const messages = run.mock.calls[1][1].messages;
    expect(messages.at(-2)).toEqual({ role: 'assistant', content: badReply });
    expect(messages.at(-1).content).toContain('not closed');
    expect(logged()).toContain('test-owner/test-repo');
    expect(logged()).toContain('parse');
    expect(logged()).not.toContain('gizli metin');
  });

  it('names the schema field in the repair request', async () => {
    const { run, ai } = fakeAi();
    run
      .mockResolvedValueOnce({ response: '{"summary":"Ozet","highlights":[]}' })
      .mockResolvedValueOnce({ response: summaryJson('Onarildi') });
    await summarizeRepo(ai, fakeDb().db, makeRepo(), null);
    expect(run.mock.calls[1][1].messages.at(-1).content).toContain('targetAudience');
  });

  it('asks again when the reply slips into another script', async () => {
    const { run, ai } = fakeAi();
    run
      .mockResolvedValueOnce({ response: summaryJson('Bir briefに基づいて yazar.') })
      .mockResolvedValueOnce({ response: summaryJson('Bir briefe göre yazar.') });
    expect((await summarizeRepo(ai, fakeDb().db, makeRepo(), null)).summary).toBe('Bir briefe göre yazar.');
    expect(run.mock.calls[1][1].messages.at(-1).content).toContain('Latin alphabet');
  });

  it('retries once when the call itself fails', async () => {
    const { run, ai } = fakeAi();
    run.mockRejectedValueOnce(new Error('capacity exceeded')).mockResolvedValueOnce({ response: summaryJson('Ikinci') });
    expect((await summarizeRepo(ai, fakeDb().db, makeRepo(), null)).summary).toBe('Ikinci');
    expect(run.mock.calls[1][1].messages).toHaveLength(2);
    expect(logged()).toContain('call');
    expect(logged()).toContain('capacity exceeded');
  });

  it('falls back to the latest real analysis in D1 after two failures', async () => {
    const { run, ai } = fakeAi();
    run.mockRejectedValue(new Error('down'));
    const { bind, db } = fakeDb([
      legacyFallback,
      JSON.stringify(fallbackSummary(makeRepo())),
      summaryJson('Son iyi'),
      summaryJson('Daha eski'),
    ]);
    expect((await summarizeRepo(ai, db, makeRepo(), null)).summary).toBe('Son iyi');
    expect(run).toHaveBeenCalledTimes(2);
    expect(bind).toHaveBeenCalledWith('test-owner/test-repo');
  });

  it('writes the last-resort text when D1 has no real analysis', async () => {
    const { run, ai } = fakeAi();
    run.mockResolvedValue({ response: 'JSON yok' });
    expect(await summarizeRepo(ai, fakeDb([legacyFallback]).db, makeRepo(), null)).toEqual(fallbackSummary(makeRepo()));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('writes the last-resort text when D1 cannot be read', async () => {
    const { run, ai } = fakeAi();
    run.mockRejectedValue(new Error('down'));
    const db = { prepare: () => { throw new Error('D1 down'); } } as unknown as D1Database;
    expect(await summarizeRepo(ai, db, makeRepo(), null)).toEqual(fallbackSummary(makeRepo()));
    expect(logged()).toContain('D1 down');
  });
});

describe('buildUserPrompt', () => {
  it('includes repo metadata', () => {
    const repo = makeRepo();
    const prompt = buildUserPrompt(repo, null);
    expect(prompt).toContain('test-owner/test-repo');
    expect(prompt).toContain('TypeScript');
    expect(prompt).toContain('A test repository');
  });

  it('includes readme when provided', () => {
    const repo = makeRepo();
    const prompt = buildUserPrompt(repo, '# My Readme\nSome content');
    expect(prompt).toContain('README icerigi');
    expect(prompt).toContain('# My Readme');
  });

  it('omits readme section when null', () => {
    const repo = makeRepo();
    const prompt = buildUserPrompt(repo, null);
    expect(prompt).not.toContain('README icerigi');
  });
});
