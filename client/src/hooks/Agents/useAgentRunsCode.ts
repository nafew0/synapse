import { Tools } from 'librechat-data-provider';
import { useGetAgentByIdQuery } from '~/data-provider';

/**
 * Whether a saved agent has the code tool. People who may use the agent but not edit it get no
 * `tools` from the server, only `can_run_code`. False for no agent and for ephemeral agents.
 */
export default function useAgentRunsCode(agentId?: string | null): boolean {
  const { data: agent } = useGetAgentByIdQuery(agentId);
  return agent?.tools?.includes(Tools.execute_code) ?? agent?.can_run_code ?? false;
}
