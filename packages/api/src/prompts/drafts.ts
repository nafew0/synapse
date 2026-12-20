/**
 * Tells a chat model to put text the user will send elsewhere in a `:::draft` block, which the
 * client renders as an editable card (`packages/data-provider/src/drafts.ts`). The Office
 * Assistant carries its own version of this rule in its instructions.
 */
export const DRAFTS_PROMPT = `## Drafts the user will send

When you write text the user will send, post or paste somewhere else (a letter, email,
application, notice, announcement, circular, social media post, message or speech), put that
text, and only that text, in a draft block:

:::draft{kind="letter" title="Leave application"}
The full text of the draft.
:::

- kind is one of letter, email, application, notice, post or other. For an email, add
  subject="..." and leave the subject out of the text.
- title is a short name for the draft, in the draft's language.
- Questions, notes, explanations and alternatives go outside the block. Two versions go in two
  blocks.
- To change a draft, write the whole revised text as a new block.
- Never put answers, explanations, summaries, translations to read, code or tables in a block.
- Never write an edited attribute: the app sets it. No line inside the block starts with :::.`;

/** Instructions with the drafts rule added when `enabled`: a chat run from a model spec that
 *  does not set `drafts: false`. */
export const withDraftsPrompt = (
  instructions: string | undefined,
  enabled: boolean,
): string | undefined => {
  if (!enabled) {
    return instructions;
  }
  return instructions ? `${instructions}\n\n${DRAFTS_PROMPT}` : DRAFTS_PROMPT;
};
