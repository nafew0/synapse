interface RobotsRule {
  allow: boolean;
  pattern: string;
}

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

const parseGroups = (robotsTxt: string): RobotsGroup[] => {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const separator = line.indexOf(':');
    if (separator < 1) {
      continue;
    }
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current || (key !== 'allow' && key !== 'disallow')) {
      continue;
    }
    if (key === 'disallow' && !value) {
      continue;
    }
    current.rules.push({ allow: key === 'allow', pattern: value });
  }
  return groups;
};

const escapeRegExp = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

const toRegExp = (pattern: string): RegExp => {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern).split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
};

const rulesFor = (groups: RobotsGroup[], agent: string): RobotsRule[] => {
  const token = agent.toLowerCase();
  const named = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = named.length > 0 ? named : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
};

/**
 * Whether robots.txt lets `agent` fetch `url`, following RFC 9309: the most specific matching
 * group (or `*`), longest matching rule wins, and an allow wins a tie.
 */
export function isAllowedByRobots(robotsTxt: string, url: URL, agent: string): boolean {
  const path = `${url.pathname}${url.search}`;
  let best: RobotsRule | null = null;
  for (const rule of rulesFor(parseGroups(robotsTxt), agent)) {
    if (!toRegExp(rule.pattern).test(path)) {
      continue;
    }
    const longer = !best || rule.pattern.length > best.pattern.length;
    const tieAllow = best && rule.pattern.length === best.pattern.length && rule.allow;
    if (longer || tieAllow) {
      best = rule;
    }
  }
  return best?.allow ?? true;
}
