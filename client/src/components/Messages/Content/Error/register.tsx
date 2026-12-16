import { setAppErrorSlots } from '~/components/Chat/Messages/Content/Parts/slots';
import { renderAppErrorText, renderAppErrorNotice } from './friendly';
import { SetKeyDialog } from '~/components/Input/SetKeyDialog';
import AttachmentRecoveryActions from './recovery';

/** Fills the parts host's error slots with this app's key dialog, recovery actions, plain-words
 *  error copy and usage-limit / access-ended notices. The surfaces that draw errors load this
 *  module, so the host never imports any of them at boot. */
setAppErrorSlots({
  renderSetKeyDialog: (props) => <SetKeyDialog {...props} />,
  renderErrorActions: (props) => <AttachmentRecoveryActions {...props} />,
  renderErrorText: renderAppErrorText,
  renderErrorNotice: renderAppErrorNotice,
});
