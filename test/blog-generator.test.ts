import { describe, it, expect, vi } from 'vitest';
import { generateBlogPost } from '../src/lib/blog-generator';

const digest = { daily: [], weekly: [], monthly: [] } as never;
const fakeAi = (...replies: string[]) => {
  const run = vi.fn();
  for (const response of replies) run.mockResolvedValueOnce({ response });
  return { run, ai: { run } as unknown as Ai };
};

describe('generateBlogPost', () => {
  it('writes the post again when it slips into another script', async () => {
    const { run, ai } = fakeAi('<p>indirme機能i</p>', '<p>indirme özelliği</p>');
    const post = await generateBlogPost(ai, digest, '2026-12-31');
    expect(post.content).toBe('<p>indirme özelliği</p>');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives no post when the second try has it too', async () => {
    const { run, ai } = fakeAi('機能', '機能');
    await expect(generateBlogPost(ai, digest, '2026-12-31')).rejects.toThrow('another script');
    expect(run).toHaveBeenCalledTimes(2);
  });
});
