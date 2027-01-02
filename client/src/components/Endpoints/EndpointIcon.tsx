import { getEndpointField, isAgentsEndpoint } from 'librechat-data-provider';
import type { TPreset, TConversation, TAgentsMap, TEndpointsConfig } from 'librechat-data-provider';
import { getModelBrand, ModelIcon } from '~/components/Chat/Menus/Endpoints/components/ModelIcon';
import OfficeAssistantAvatar, { isOfficeAssistantId } from '~/components/OfficeAssistantAvatar';
import ConvoIconURL from '~/components/Endpoints/ConvoIconURL';
import { getAgentAvatarUrl, getIconEndpoint } from '~/utils';
import MinimalIcon from '~/components/Endpoints/MinimalIcon';
import { resolveProviderIcon } from '~/hooks/Endpoint';
import { isImageURL } from '~/utils/icons';

const emptyEndpointsConfig = {} as TEndpointsConfig;

export default function EndpointIcon({
  conversation,
  endpointsConfig = emptyEndpointsConfig,
  className = 'me-0',
  agentsMap,
  context,
  size = 20,
  animated = true,
}: {
  conversation: TConversation | TPreset | null;
  endpointsConfig: TEndpointsConfig;
  containerClassName?: string;
  context?: 'message' | 'nav' | 'landing' | 'menu-item';
  agentsMap?: TAgentsMap;
  className?: string;
  size?: number;
  /** The Office Assistant avatar moves unless the caller asks for a still one. */
  animated?: boolean;
}) {
  const convoIconURL = conversation?.iconURL ?? '';
  const originalEndpoint = conversation?.endpoint;
  let endpoint = originalEndpoint;
  endpoint = getIconEndpoint({ endpointsConfig, iconURL: convoIconURL, endpoint });

  const endpointIconURL = getEndpointField(endpointsConfig, endpoint, 'iconURL');
  const { provider } = resolveProviderIcon({ endpoint, endpointsConfig });

  const isAgent = isAgentsEndpoint(endpoint);
  const agent = isAgent ? agentsMap?.[conversation?.agent_id ?? ''] : null;
  const agentAvatar = getAgentAvatarUrl(agent) ?? '';
  const agentName = agent?.name ?? '';
  const hasCustomIcon =
    isImageURL(convoIconURL) || (convoIconURL !== '' && convoIconURL !== originalEndpoint);

  if (!hasCustomIcon && isAgent && isOfficeAssistantId(conversation?.agent_id)) {
    return <OfficeAssistantAvatar size={size} className={className} animated={animated} />;
  }

  const iconURL = hasCustomIcon ? convoIconURL : agentAvatar || convoIconURL;

  /** Synapse: the four main model makers keep their full-colour brand avatars. */
  const model = conversation?.model;
  if (!hasCustomIcon && !agentAvatar && model && getModelBrand(model, endpoint ?? '')) {
    return <ModelIcon modelId={model} endpoint={endpoint ?? ''} size={size} />;
  }

  if (isImageURL(iconURL)) {
    return (
      <ConvoIconURL
        iconURL={iconURL}
        modelLabel={agentName || conversation?.chatGptLabel || conversation?.modelLabel || ''}
        provider={provider}
        context={context}
        agentAvatar={agentAvatar}
        agentName={agentName}
      />
    );
  }

  return (
    <MinimalIcon
      iconURL={endpointIconURL}
      endpoint={endpoint}
      endpointsConfig={endpointsConfig}
      model={conversation?.model}
      error={false}
      className={className}
      size={size}
      isCreatedByUser={false}
      chatGptLabel={undefined}
      modelLabel={undefined}
    />
  );
}
