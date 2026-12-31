import fs from 'fs';
import path from 'path';
import { load } from 'js-yaml';
import { extractLibreChatParams } from '~/utils/llm';

type Manifest = {
  master: { model_parameters: Record<string, unknown> };
};

const manifestPath = path.resolve(__dirname, '../../../../../config/phase-one-office-agents.yaml');

describe('Office Assistant manifest model_parameters', () => {
  const manifest = load(fs.readFileSync(manifestPath, 'utf8')) as Manifest;
  const params = extractLibreChatParams(manifest.master.model_parameters);

  it('leaves room for ten web pages in the prompt, below the 100K price jump', () => {
    const { maxOutputTokens } = manifest.master.model_parameters;
    const promptBudget = (Number(params.maxContextTokens) - Number(maxOutputTokens)) * 0.9;
    expect(promptBudget).toBeGreaterThan(75000);
    expect(promptBudget).toBeLessThan(100000);
  });

  it('keeps one read of five 12,000-character pages whole', () => {
    expect(params.maxToolResultChars).toBeGreaterThanOrEqual(5 * 12000);
  });

  it('keeps LibreChat-only keys out of the model request options', () => {
    expect(params.modelOptions).toEqual({
      thinking: true,
      effort: 'medium',
      maxOutputTokens: 64000,
    });
  });
});
