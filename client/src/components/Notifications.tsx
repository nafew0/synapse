import { useAtomValue } from 'jotai';
import { Toaster } from '@librechat/client';
import { notificationPositionAtom } from '~/store/notificationPosition';

/** Keeps toasts over the chat column; `useToastArea` publishes how far it sits from each side. */
const CHAT_COLUMN =
  'right-[calc(var(--toast-area-right,0px)_+_1rem)] left-[calc(var(--toast-area-left,0px)_+_1rem)]';

/** The toasts of one window, where the reader chose to have them. */
export default function Notifications({ container }: { container?: HTMLElement }) {
  const position = useAtomValue(notificationPositionAtom);
  return <Toaster container={container} position={position} viewportClassName={CHAT_COLUMN} />;
}
