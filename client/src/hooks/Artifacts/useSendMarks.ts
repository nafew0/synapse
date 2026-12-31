import { useCallback } from 'react';
import { useArtifactsContext } from '~/Providers/ArtifactsContext';
import { useChatContext, useChatFormContext } from '~/Providers';
import useSubmitMessage from '~/hooks/Messages/useSubmitMessage';
import { hasIncompleteFiles } from '~/utils';

/** Sends the waiting comments with whatever is in the message box, as its send button would. */
export default function useSendMarks() {
  const { files } = useChatContext();
  const { getValues } = useChatFormContext();
  const { isSubmitting } = useArtifactsContext();
  const { submitMessage } = useSubmitMessage();

  const sendMarks = useCallback(
    () => submitMessage({ text: getValues('text') ?? '' }),
    [getValues, submitMessage],
  );

  return { canSend: !isSubmitting && !hasIncompleteFiles(files), sendMarks };
}
