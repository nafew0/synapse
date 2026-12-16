import { memo } from 'react';
import { useMessagesHost } from '@librechat/chat/react';
import { MessageIcon as ChatMessageIcon } from '@librechat/chat/components';
import type { MessageIconProps } from '@librechat/chat/react';
import type { NamedExoticComponent } from 'react';
import { getModelBrand, ModelIcon } from '~/components/Chat/Menus/Endpoints/components/ModelIcon';
import OfficeAssistantAvatar, { isOfficeAssistantId } from '~/components/OfficeAssistantAvatar';
import { isImageURL } from '~/utils/icons';
import { getIconEndpoint } from '~/utils';

const ICON_SIZE = 28.8;

function arePropsEqual(prev: MessageIconProps, next: MessageIconProps): boolean {
  return (
    prev.iconData?.endpoint === next.iconData?.endpoint &&
    prev.iconData?.model === next.iconData?.model &&
    prev.iconData?.iconURL === next.iconData?.iconURL &&
    prev.iconData?.modelLabel === next.iconData?.modelLabel &&
    prev.iconData?.isCreatedByUser === next.iconData?.isCreatedByUser &&
    prev.agent?.id === next.agent?.id &&
    prev.agent?.name === next.agent?.name &&
    prev.agent?.avatar?.filepath === next.agent?.avatar?.filepath
  );
}

/**
 * A message author's icon: the Office Assistant mascot for its replies, the model's own brand mark
 * (not the OpenRouter endpoint icon) when only an endpoint fallback is known, else the chat
 * package's icon.
 */
function MessageIconBody({ iconData, agent }: MessageIconProps) {
  const { useEndpointsConfig } = useMessagesHost();
  const endpointsConfig = useEndpointsConfig?.() ?? undefined;
  const iconURL = iconData?.iconURL;

  if (isOfficeAssistantId(agent?.id) && !isImageURL(iconURL)) {
    return <OfficeAssistantAvatar size={ICON_SIZE} />;
  }

  const endpoint =
    getIconEndpoint({ endpointsConfig, iconURL, endpoint: iconData?.endpoint }) ?? '';
  const hasEntityAvatar = Boolean(agent?.avatar?.filepath);
  const hasEndpointFallbackIcon = !iconURL || iconURL === iconData?.endpoint;
  if (
    iconData?.isCreatedByUser !== true &&
    !hasEntityAvatar &&
    hasEndpointFallbackIcon &&
    iconData?.model &&
    getModelBrand(iconData.model, endpoint)
  ) {
    return <ModelIcon modelId={iconData.model} endpoint={endpoint} size={ICON_SIZE} />;
  }

  return <ChatMessageIcon iconData={iconData} agent={agent} />;
}

const MessageIcon: NamedExoticComponent<MessageIconProps> = memo(MessageIconBody, arePropsEqual);
MessageIcon.displayName = 'MessageIcon';

/** How message rows draw an author's icon in this app; registered on the messages host. */
export function renderAppMessageIcon(props: MessageIconProps) {
  return <MessageIcon {...props} />;
}

export default MessageIcon;
