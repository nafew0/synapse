import {
  Bot,
  Zap,
  Store,
  Cable,
  Search,
  SquarePen,
  NotebookText,
  MessageCircle,
  ChartNoAxesColumn,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * One glyph per app section, shared by the sidebar and every other surface that names the
 * section (empty states, menus, chips, marketplace kinds), so the two cannot drift apart.
 * Call sites keep their own size and color; only the glyph comes from here.
 * Chats, prompts and skills use Synapse's icon set.
 */
export type Section =
  | 'newChat'
  | 'search'
  | 'chats'
  | 'agents'
  | 'prompts'
  | 'skills'
  | 'mcp'
  | 'marketplace'
  | 'insights';

export const SectionIcons: Readonly<Record<Section, LucideIcon>> = {
  newChat: SquarePen,
  search: Search,
  chats: MessageCircle,
  agents: Bot,
  prompts: NotebookText,
  skills: Zap,
  mcp: Cable,
  marketplace: Store,
  insights: ChartNoAxesColumn,
};
