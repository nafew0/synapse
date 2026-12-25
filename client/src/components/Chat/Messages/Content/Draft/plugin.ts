import { visit } from 'unist-util-visit';
import { DRAFT_DIRECTIVE } from 'librechat-data-provider';
import type { Pluggable } from 'unified';
import { DRAFT_ORDINAL } from './number';

type DirectiveNode = {
  type: string;
  name?: string;
  attributes?: Record<string, string | null | undefined> | null;
  data?: { hName?: string; hProperties?: Record<string, string> };
};

/** Renders `:::draft` containers through the `draft` component, passing only their ordinal:
 *  the card reads everything else from the source text. */
export const draftPlugin: Pluggable = () => (tree) => {
  visit(tree, 'containerDirective', (node: DirectiveNode) => {
    if (node.name !== DRAFT_DIRECTIVE) {
      return;
    }
    node.data = {
      ...node.data,
      hName: DRAFT_DIRECTIVE,
      hProperties: { ordinal: node.attributes?.[DRAFT_ORDINAL] ?? '' },
    };
  });
};
