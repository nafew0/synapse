import type { ResolveLink } from '../scope/canonical';
import type { XmlNode } from '../scope/xml';
import { plainValue } from '../scope/xml';

/** Numbers a save gives out again: they identify an element but say nothing about it. */
const RENUMBERED = /^(?:rsid\w*|paraId|textId|anchorId|editId|tplc|nsid|durableId)$/;
const NAMESPACES = /^(?:xmlns|xml|mc)(?::|$)/;
const PASSED = new Set([
  'Fallback',
  'proofErr',
  'bookmarkStart',
  'bookmarkEnd',
  'lastRenderedPageBreak',
  'cnfStyle',
  'nsid',
  'tmpl',
  'rsid',
]);

const localName = (name: string): string => name.slice(name.indexOf(':') + 1);

const isObjectName = (node: XmlNode, name: string): boolean =>
  (node.name === 'docPr' || node.name === 'cNvPr') && (name === 'id' || name === 'name');

function attrKeys(node: XmlNode, resolve: ResolveLink): string {
  const attrs: string[] = [];
  for (const [name, value] of node.attrs) {
    const local = localName(name);
    if (NAMESPACES.test(name) || RENUMBERED.test(local) || isObjectName(node, local)) {
      continue;
    }
    const linked = name.includes(':') ? resolve(value) : undefined;
    attrs.push(`${local}=${linked ?? plainValue(value)}`);
  }
  return attrs.sort().join(' ');
}

/**
 * Any WordprocessingML by content: attribute order, prefixes, revision numbers, object numbers and
 * relationship numbers do not count. `boxKey` reads the text of a text box by meaning.
 */
export function wordKey(
  node: XmlNode,
  resolve: ResolveLink = () => undefined,
  boxKey?: (box: XmlNode) => string,
): string {
  if (PASSED.has(node.name)) {
    return '';
  }
  if (boxKey && node.name === 'txbxContent') {
    return `<text ${boxKey(node)}>`;
  }
  const children = node.children.map((child) => wordKey(child, resolve, boxKey)).join('');
  return `<${node.name} ${attrKeys(node, resolve)}>${node.text.trim()}${children}</>`;
}
