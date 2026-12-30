/** Called every so often while reading; throws when the time is up. */
export type Tick = () => void;

export interface XmlNode {
  /** Without its namespace prefix. */
  name: string;
  /** Names keep their prefix. */
  attrs: Map<string, string>;
  children: XmlNode[];
  text: string;
}

export interface XmlHandler {
  /** `attrs` is the raw text between the tag's name and its end; see `eachAttr`. */
  open(name: string, attrs: string): void;
  close(name: string): void;
  text(value: string): void;
}

const TAGS_PER_TICK = 4096;
const ENTITY = /&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function fromCodePoint(code: number): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

function decodeXml(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(ENTITY, (_, hex?: string, decimal?: string, name?: string) => {
    if (name) {
      return NAMED[name.toLowerCase()];
    }
    return fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal));
  });
}

export function eachAttr(raw: string, visit: (name: string, value: string) => void): void {
  for (const [, name, double, single] of raw.matchAll(ATTRIBUTE)) {
    visit(name, decodeXml(double ?? single ?? ''));
  }
}

export function readAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  eachAttr(raw, (name, value) => attrs.set(name, value));
  return attrs;
}

/** Position of the `>` that ends the tag starting at `start`; a quoted `>` does not count. */
function tagEnd(xml: string, start: number): number {
  let quote = 0;
  for (let i = start + 1; i < xml.length; i++) {
    const code = xml.charCodeAt(i);
    if (quote) {
      quote = code === quote ? 0 : quote;
      continue;
    }
    if (code === 0x22 || code === 0x27) {
      quote = code;
      continue;
    }
    if (code === 0x3e) {
      return i;
    }
  }
  throw new Error('XML tag is not closed');
}

/** End of a comment, instruction, CDATA section or declaration at `start`; null for a tag. */
function skipMarkup(xml: string, start: number, handler: XmlHandler): number | null {
  const next = xml.charCodeAt(start + 1);
  if (next !== 0x21 && next !== 0x3f) {
    return null;
  }
  const isCdata = xml.startsWith('<![CDATA[', start);
  let closing = '>';
  if (isCdata) {
    closing = ']]>';
  } else if (next === 0x3f) {
    closing = '?>';
  } else if (xml.startsWith('<!--', start)) {
    closing = '-->';
  }
  const end = xml.indexOf(closing, start + 2);
  if (end < 0) {
    throw new Error('XML markup is not closed');
  }
  if (isCdata) {
    handler.text(xml.slice(start + 9, end));
  }
  return end + closing.length;
}

const NAME_END = /[\s/>]/;

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

/** Reads XML tag by tag, so a large sheet never becomes a tree. Entities are never expanded. */
export function scanXml(xml: string, handler: XmlHandler, tick: Tick): void {
  let position = 0;
  let tags = 0;
  for (;;) {
    const start = xml.indexOf('<', position);
    if (start < 0) {
      return;
    }
    if (start > position) {
      handler.text(decodeXml(xml.slice(position, start)));
    }
    if (++tags % TAGS_PER_TICK === 0) {
      tick();
    }
    const skipped = skipMarkup(xml, start, handler);
    if (skipped != null) {
      position = skipped;
      continue;
    }
    const end = tagEnd(xml, start);
    position = end + 1;
    if (xml.charCodeAt(start + 1) === 0x2f) {
      handler.close(localName(xml.slice(start + 2, end).trim()));
      continue;
    }
    const selfClosed = xml.charCodeAt(end - 1) === 0x2f;
    const tag = xml.slice(start + 1, selfClosed ? end - 1 : end);
    const nameEnd = tag.search(NAME_END);
    const name = localName(nameEnd < 0 ? tag : tag.slice(0, nameEnd));
    handler.open(name, nameEnd < 0 ? '' : tag.slice(nameEnd));
    if (selfClosed) {
      handler.close(name);
    }
  }
}

const createNode = (name: string, attrs = ''): XmlNode => ({
  name,
  attrs: readAttrs(attrs),
  children: [],
  text: '',
});

/**
 * Builds nodes from scanned tags and hands each finished node at `depth` to `onNode`: 0 is the
 * root, 1 its children. Nodes above `depth` keep no children, so they cost nothing.
 */
export function createTreeBuilder(depth: number, onNode: (node: XmlNode) => void): XmlHandler {
  const stack: XmlNode[] = [];
  return {
    open(name, attrs) {
      const node = createNode(name, attrs);
      if (stack.length > depth) {
        stack[stack.length - 1].children.push(node);
      }
      stack.push(node);
    },
    close() {
      const node = stack.pop();
      if (node && stack.length === depth) {
        onNode(node);
      }
    },
    text(value) {
      if (stack.length > depth) {
        stack[stack.length - 1].text += value;
      }
    },
  };
}

export function parseXml(xml: string, tick: Tick): XmlNode {
  let root: XmlNode | undefined;
  scanXml(
    xml,
    createTreeBuilder(0, (node) => {
      root ??= node;
    }),
    tick,
  );
  if (!root) {
    throw new Error('XML has no root element');
  }
  return root;
}

export const childOf = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  node?.children.find((child) => child.name === name);

export const childrenOf = (node: XmlNode | undefined, name: string): XmlNode[] =>
  node?.children.filter((child) => child.name === name) ?? [];

/** `1` and `true` as true; an absent value as `fallback`. */
export function isOn(value: string | undefined, fallback = false): boolean {
  return value == null ? fallback : value === '1' || value === 'true';
}

const NUMERIC = /^-?(?:\d+\.?\d*|\.\d+)$/;

/** One spelling for values that mean the same: `true` and `1`, `0.70` and `0.7`. */
export function plainValue(value: string): string {
  if (value === 'true') {
    return '1';
  }
  if (value === 'false') {
    return '0';
  }
  return NUMERIC.test(value) && value.length <= 15 ? String(Number(value)) : value.trim();
}
