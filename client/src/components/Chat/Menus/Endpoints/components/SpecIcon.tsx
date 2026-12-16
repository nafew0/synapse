import React, { memo } from 'react';
import { ProviderIcon } from '@librechat/client';
import type { TModelSpec, TEndpointsConfig } from 'librechat-data-provider';
import { EntityEndpointMark, isEntityEndpoint } from '~/components/Endpoints/EntityEndpointMark';
import OfficeAssistantAvatar, { isOfficeAssistantId } from '~/components/OfficeAssistantAvatar';
import { URLIcon } from '~/components/Endpoints/URLIcon';
import { getModelBrand, ModelIcon } from './ModelIcon';
import { useProviderIcon } from '~/hooks/Endpoint';
import { getModelSpecIconURL } from '~/utils';

interface SpecIconProps {
  currentSpec: TModelSpec;
  endpointsConfig: TEndpointsConfig;
  /** Avatar of the agent this spec targets, used when the spec defines no icon of its own. */
  agentAvatarURL?: string;
  /** The agent this spec targets; the Office Assistant shows its own avatar. */
  agentId?: string;
  officeAssistantSize?: number;
}

const SpecIcon: React.FC<SpecIconProps> = ({
  currentSpec,
  endpointsConfig,
  agentAvatarURL,
  agentId,
  officeAssistantSize = 20,
}) => {
  const iconURL = getModelSpecIconURL(currentSpec, agentAvatarURL);
  const endpoint = currentSpec.preset?.endpoint;
  const { provider, imageURL } = useProviderIcon({ endpoint, endpointsConfig, iconURL });
  const { provider: fallbackProvider } = useProviderIcon({ endpoint, endpointsConfig });
  const modelId = currentSpec.preset?.model;

  if (isOfficeAssistantId(agentId)) {
    return <OfficeAssistantAvatar size={officeAssistantSize} className="shrink-0 rounded-full" />;
  }

  /** Synapse: specs for the four main model makers keep their full-colour brand avatars. */
  if (
    !currentSpec.iconURL &&
    !currentSpec.preset?.iconURL &&
    !agentAvatarURL &&
    typeof modelId === 'string' &&
    getModelBrand(modelId, endpoint ?? '')
  ) {
    return <ModelIcon modelId={modelId} endpoint={endpoint ?? ''} />;
  }

  if (imageURL) {
    return (
      <URLIcon
        iconURL={imageURL}
        altName={currentSpec.name}
        className="icon-md shrink-0 overflow-hidden rounded-full"
        provider={fallbackProvider}
      />
    );
  }

  if (isEntityEndpoint(iconURL || endpoint)) {
    return <EntityEndpointMark endpoint={iconURL || endpoint} />;
  }

  return (
    <ProviderIcon provider={provider} model={modelId} size={20} className="icon-md shrink-0" />
  );
};

export default memo(SpecIcon);
