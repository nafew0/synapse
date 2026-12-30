import { useContext } from 'react';
import { Constants } from 'librechat-data-provider';
import { useShareContext } from '~/Providers/ShareContext';
import { ChatContext } from '~/Providers/ChatContext';
import { useGetStartupConfig } from '~/data-provider';
import { takesImageMarks } from '~/utils/marks';

const MARKABLE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

/**
 * Whether marks on pictures are shown here, and whether the user can add one to a picture of this
 * type. Works outside a chat too, such as in search results, where nothing can be added.
 */
export default function useImageMarks(type?: string) {
  const isShared = useShareContext().isSharedConvo === true;
  const { data: startupConfig } = useGetStartupConfig({ enabled: !isShared });
  const chat = useContext(ChatContext);
  const conversation = chat?.conversation;

  const isOn = !isShared && startupConfig?.interface?.fileMarks === true;
  const canMark =
    isOn &&
    conversation != null &&
    conversation.subagentThread == null &&
    chat?.isSubmitting !== true &&
    MARKABLE_TYPES.has(type ?? '') &&
    takesImageMarks({ specName: conversation.spec, startupConfig });

  return { isOn, canMark, conversationId: conversation?.conversationId ?? Constants.NEW_CONVO };
}
