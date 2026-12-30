import React, { forwardRef } from 'react';
import { Send } from 'lucide-react';
import { useWatch } from 'react-hook-form';
import { TooltipAnchor } from '@librechat/client';
import type { Control } from 'react-hook-form';
import { cn, isSubmittableMessage } from '~/utils';
import { useLocalize } from '~/hooks';

type SendButtonProps = {
  disabled: boolean;
  control: Control<{ text: string }>;
  /** Number of attached files and file comments; either allows sending without text */
  fileCount?: number;
  /** Set while the mic records: the button stops the recording and sends it once transcribed */
  onVoiceSend?: () => void;
};

type SubmitButtonProps = {
  disabled: boolean;
  onVoiceSend?: () => void;
};

const SubmitButton = React.memo(
  forwardRef((props: SubmitButtonProps, ref: React.ForwardedRef<HTMLButtonElement>) => {
    const localize = useLocalize();
    const label = localize(
      props.onVoiceSend ? 'com_ui_voice_stop_and_send' : 'com_nav_send_message',
    );
    return (
      <TooltipAnchor
        description={label}
        render={
          <button
            ref={ref}
            aria-label={label}
            id="send-button"
            disabled={props.disabled}
            className={cn(
              'lc-send-button size-theme-control rounded-theme-control-round bg-text-primary p-theme-compact text-text-primary outline-offset-4 transition-all duration-theme-normal disabled:cursor-not-allowed disabled:text-text-secondary disabled:opacity-10',
            )}
            data-testid="send-button"
            type={props.onVoiceSend ? 'button' : 'submit'}
            onClick={props.onVoiceSend}
          >
            <span className="flex items-center justify-center" data-state="closed">
              <Send className="lc-send-plane size-5" strokeWidth={2} aria-hidden="true" />
            </span>
          </button>
        }
      />
    );
  }),
);

const SendButton = React.memo(
  forwardRef((props: SendButtonProps, ref: React.ForwardedRef<HTMLButtonElement>) => {
    const data = useWatch({ control: props.control });
    const canSubmit = isSubmittableMessage(data?.text, props.fileCount);
    if (props.onVoiceSend) {
      return <SubmitButton ref={ref} disabled={props.disabled} onVoiceSend={props.onVoiceSend} />;
    }
    return <SubmitButton ref={ref} disabled={props.disabled || !canSubmit} />;
  }),
);

export default SendButton;
