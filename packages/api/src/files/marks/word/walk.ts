import type { XmlNode } from '../scope/xml';

/** Drawings hold text boxes, and a `Fallback` repeats what its `Choice` already says. */
const DRAWN = new Set(['drawing', 'pict', 'object', 'txbxContent', 'Fallback']);
const DELETED = new Set(['del', 'moveFrom']);
const PROPERTIES = /Pr(?:Ex)?$/;
const CHARACTERS: Record<string, string> = { tab: '\t', br: '\n', cr: '\n', noBreakHyphen: '-' };

const isPassed = (name: string): boolean => DRAWN.has(name) || PROPERTIES.test(name);

/** An attribute by its name without the prefix. */
export function attrOf(node: XmlNode | undefined, name: string): string | undefined {
  if (!node) {
    return undefined;
  }
  const direct = node.attrs.get(`w:${name}`) ?? node.attrs.get(name);
  if (direct != null) {
    return direct;
  }
  for (const [key, value] of node.attrs) {
    if (key.endsWith(`:${name}`)) {
      return value;
    }
  }
  return undefined;
}

/**
 * The nearest elements named in `names` under a node, through content controls and other wrappers.
 *
 * Over `p` this is the numbering of body paragraphs: every `w:p` under `w:body` from 1 in document
 * order, those in tables and nested tables and the empty ones included, those in text boxes left
 * out. `skill/docx/scripts/paragraphs.py` counts with the same rule, and both are tested against
 * `tests/skill/docx/paragraphs/paragraphs.json`.
 */
export function eachNearest(
  node: XmlNode,
  names: ReadonlySet<string>,
  visit: (found: XmlNode) => void,
): void {
  for (const child of node.children) {
    if (names.has(child.name)) {
      visit(child);
      continue;
    }
    if (!isPassed(child.name)) {
      eachNearest(child, names, visit);
    }
  }
}

/** The run a piece of text is in and the link around it; no run for text of an equation. */
export interface TextPlace {
  run?: XmlNode;
  link?: XmlNode;
}

export interface TextVisitor {
  text(value: string, place: TextPlace): void;
  /** A drawing, picture or embedded object. */
  drawn?(node: XmlNode): void;
  /** Content a tracked change removed. */
  deleted?(node: XmlNode): void;
  /** Any other element inside the paragraph, before its own content. */
  element?(node: XmlNode): void;
}

function characterOf(node: XmlNode): string | undefined {
  if (node.name !== 'sym') {
    return CHARACTERS[node.name];
  }
  const code = parseInt(attrOf(node, 'char') ?? '', 16);
  return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

const isMath = ({ name }: XmlNode): boolean => name === 'oMath' || name === 'oMathPara';

/** Walks what a paragraph says, in order: tracked deletions and field codes are not text. */
export function walkText(node: XmlNode, visitor: TextVisitor, place: TextPlace = {}): void {
  for (const child of node.children) {
    if (DRAWN.has(child.name)) {
      visitor.drawn?.(child);
      continue;
    }
    if (DELETED.has(child.name)) {
      visitor.deleted?.(child);
      continue;
    }
    if (PROPERTIES.test(child.name)) {
      continue;
    }
    visitor.element?.(child);
    const character = child.name === 't' ? child.text : characterOf(child);
    if (character != null) {
      visitor.text(character, place);
      continue;
    }
    if (isMath(child)) {
      walkText(child, { text: (value) => visitor.text(value, {}) });
      continue;
    }
    walkText(child, visitor, {
      run: child.name === 'r' ? child : place.run,
      link: child.name === 'hyperlink' ? child : place.link,
    });
  }
}

export function rawText(paragraph: XmlNode): string {
  let text = '';
  walkText(paragraph, {
    text: (value) => {
      text += value;
    },
  });
  return text;
}
