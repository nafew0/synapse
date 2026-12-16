import { Lock, Mail, ExternalLink } from 'lucide-react';
import type { TUserChatAccess } from 'librechat-data-provider';
import { useGetUserQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const CONTACT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A mailto link for an email address, the link itself for an http(s) URL, or `null`. */
export function contactHref(contact?: string): string | null {
  const value = contact?.trim();
  if (!value) {
    return null;
  }
  if (CONTACT_EMAIL.test(value)) {
    return `mailto:${value}`;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Takes the composer's place once the user's institution has ended chat access, so members learn
 * it before typing rather than from a refused message. Rechecks on window focus, so restoring
 * access brings the composer back without a reload.
 */
export default function AccessEnded({
  access,
  className,
}: {
  access: TUserChatAccess;
  className?: string;
}) {
  const localize = useLocalize();
  useGetUserQuery({ refetchOnWindowFocus: true });
  const href = contactHref(access.contact);
  const isEmail = href?.startsWith('mailto:') === true;
  const ContactIcon = isEmail ? Mail : ExternalLink;

  return (
    <section
      role="status"
      aria-labelledby="access-ended-title"
      className={cn('mx-auto w-full sm:px-2 md:max-w-3xl xl:max-w-4xl', className)}
    >
      <div className="border-status-warning-border bg-surface-chat flex gap-3.5 rounded-t-3xl border px-5 py-4 shadow-md sm:gap-4 sm:rounded-3xl">
        <div className="bg-status-warning-subtle flex size-9 flex-none items-center justify-center rounded-xl sm:size-10">
          <Lock className="text-status-warning size-[18px] sm:size-5" aria-hidden={true} />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="access-ended-title"
            className="text-1sm text-text-primary mb-1 font-semibold sm:text-base"
          >
            {localize('com_error_access_ended_title')}
          </h2>
          <p className="text-text-secondary sm:text-1sm text-sm leading-relaxed whitespace-pre-line">
            {access.message ?? localize('com_error_access_ended')}
          </p>
          <p className="text-text-secondary mt-1 text-sm">
            {localize('com_ui_access_ended_history')}
          </p>
          {href != null && (
            <a
              href={href}
              target={isEmail ? undefined : '_blank'}
              rel={isEmail ? undefined : 'noopener noreferrer'}
              className="border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-ring-primary mt-3 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2"
            >
              <ContactIcon className="size-4" aria-hidden={true} />
              {localize('com_ui_access_ended_contact')}
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
