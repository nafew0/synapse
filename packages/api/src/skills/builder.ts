import {
  partitionIssues,
  validateSkillName,
  validateSkillDescription,
} from '@librechat/data-schemas';
import {
  SKILL_BODY_MAX_LENGTH,
  SKILL_BUILDER_MAX_EXAMPLES,
  SKILL_BUILDER_EXAMPLE_MAX_LENGTH,
  SKILL_BUILDER_PROMPT_MAX_LENGTH,
  SKILL_BUILDER_FEEDBACK_MAX_LENGTH,
} from 'librechat-data-provider';
import type { TSkillDraft, TGenerateSkillDraft } from 'librechat-data-provider';
import { parseSkillMarkdown } from './parse';

/** System prompt for the model that drafts a SKILL.md from a user's description. */
export const SKILL_BUILDER_PROMPT = `You write skills for an AI assistant. A skill is one SKILL.md file the assistant loads when a request matches its description.

Reply with ONLY the SKILL.md, no commentary and no code fence:

---
name: <kebab-case-name>
description: <what it does and when to use it>
---

# <Title>

## When to use
## Steps
## Output
## Example

Rules:
- name: lowercase letters, digits and hyphens, at most 64 characters. Never start it with "anthropic-" or "claude-", and never use help, clear, compact, model, exit, quit or settings.
- description: one or two sentences, at most 600 characters. Name the task, the phrases users will type that should trigger it, and what it is not for. A vague description means the skill is never used.
- Body: imperative voice, concrete numbered steps, an exact output format and one short example. No filler and no explanation of what a skill is.
- Write in the language of the user's request.
- Never include passwords, API keys or personal data.`;

/** Output cap for a draft: room for a full SKILL.md without an unbounded bill. */
export const SKILL_BUILDER_MAX_OUTPUT_TOKENS = 4096;

type BuilderInputResult = { input: TGenerateSkillDraft } | { error: string };

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseDraft(value: unknown): TSkillDraft | undefined {
  if (value == null || typeof value !== 'object') {
    return undefined;
  }
  const { name, description, body } = value as Partial<Record<keyof TSkillDraft, unknown>>;
  const draft = {
    name: cleanString(name),
    description: cleanString(description),
    body: typeof body === 'string' ? body : '',
  };
  if (!draft.name || !draft.description || draft.body.length > SKILL_BODY_MAX_LENGTH) {
    return undefined;
  }
  return draft;
}

/** Validates and normalizes a POST `/api/skills/generate` body. */
export function parseBuilderInput(body: unknown): BuilderInputResult {
  const raw = (body ?? {}) as Partial<Record<keyof TGenerateSkillDraft, unknown>>;
  const prompt = cleanString(raw.prompt);
  if (!prompt) {
    return { error: 'Describe what the skill should do' };
  }
  if (prompt.length > SKILL_BUILDER_PROMPT_MAX_LENGTH) {
    return {
      error: `The description must be ${SKILL_BUILDER_PROMPT_MAX_LENGTH} characters or less`,
    };
  }
  if (raw.examples != null && !Array.isArray(raw.examples)) {
    return { error: 'examples must be a list' };
  }
  const examples = (raw.examples ?? []).map(cleanString).filter(Boolean);
  if (examples.length > SKILL_BUILDER_MAX_EXAMPLES) {
    return { error: `Give at most ${SKILL_BUILDER_MAX_EXAMPLES} examples` };
  }
  if (examples.some((example) => example.length > SKILL_BUILDER_EXAMPLE_MAX_LENGTH)) {
    return { error: `Each example must be ${SKILL_BUILDER_EXAMPLE_MAX_LENGTH} characters or less` };
  }
  const feedback = cleanString(raw.feedback);
  if (feedback.length > SKILL_BUILDER_FEEDBACK_MAX_LENGTH) {
    return { error: `Feedback must be ${SKILL_BUILDER_FEEDBACK_MAX_LENGTH} characters or less` };
  }
  const draft = parseDraft(raw.draft);
  if (feedback && !draft) {
    return { error: 'Feedback needs the draft it applies to' };
  }
  return {
    input: {
      prompt,
      ...(examples.length > 0 && { examples }),
      ...(draft && feedback && { draft, feedback }),
    },
  };
}

/** Renders a draft back into SKILL.md form, the shape the model is asked to revise. */
export function toSkillMarkdown(draft: TSkillDraft): string {
  const description = draft.description.replace(/\s+/g, ' ');
  return `---\nname: ${draft.name}\ndescription: ${JSON.stringify(description)}\n---\n\n${draft.body.trim()}\n`;
}

/** The user turn sent to the builder model. Untrusted text is fenced in tags, never merged into the instructions. */
export function buildBuilderMessage({
  prompt,
  examples,
  draft,
  feedback,
}: TGenerateSkillDraft): string {
  const parts = [`<request>\n${prompt}\n</request>`];
  if (examples?.length) {
    const list = examples.map((example) => `- ${example}`).join('\n');
    parts.push(`<example_requests>\n${list}\n</example_requests>`);
  }
  if (draft && feedback) {
    parts.push(`<current_draft>\n${toSkillMarkdown(draft)}</current_draft>`);
    parts.push(`<feedback>\n${feedback}\n</feedback>`);
    parts.push('Revise the current draft to address the feedback. Return the whole SKILL.md.');
  }
  return parts.join('\n\n');
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
}

/**
 * Turns the model's reply into a draft, or `null` when it is not a usable
 * SKILL.md. Uses the same parser and validators as upload and create, so a
 * returned draft always passes `POST /api/skills`.
 */
export function toSkillDraft(reply: string): TSkillDraft | null {
  const markdown = stripCodeFence(reply).replace(/\r\n/g, '\n');
  const parsed = parseSkillMarkdown(markdown);
  if (parsed.parseError) {
    return null;
  }
  const name = parsed.name.trim();
  const description = parsed.description.trim();
  const body = stripFrontmatter(markdown);
  const { errors } = partitionIssues([
    ...validateSkillName(name),
    ...validateSkillDescription(description),
  ]);
  if (errors.length > 0 || !body || body.length > SKILL_BODY_MAX_LENGTH) {
    return null;
  }
  return { name, description, body };
}

/** Text of a LangChain message `content`, which is a string or a list of parts. */
export function extractReplyText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part) =>
      part != null && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('');
}
