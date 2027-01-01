import { Button } from '@librechat/client';
import { useBrowserExtensionCode, useSignOutBrowserExtensions } from '~/data-provider';
import { useLocalize } from '~/hooks';

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Shows a one-time code to type into the Synapse Browser extension, which signs it in to this account. */
export default function Connect() {
  const localize = useLocalize();
  const code = useBrowserExtensionCode();
  const signOut = useSignOutBrowserExtensions();

  return (
    <main className="bg-surface-primary flex h-full w-full items-start justify-center overflow-y-auto p-4 sm:pt-16">
      <section
        aria-labelledby="browser-extension-connect-title"
        className="border-border-light w-full max-w-md space-y-4 rounded-xl border p-6"
      >
        <h1
          id="browser-extension-connect-title"
          className="text-text-primary text-xl font-semibold"
        >
          {localize('com_ui_browser_ext_connect_title')}
        </h1>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_browser_ext_connect_intro')}
        </p>
        {code.data ? (
          <div className="space-y-2" role="status">
            <p
              className="text-text-primary text-center font-mono text-3xl font-semibold tracking-widest select-all"
              aria-label={localize('com_ui_browser_ext_code_label')}
            >
              {code.data.code}
            </p>
            <p className="text-text-secondary text-center text-xs">
              {localize('com_ui_browser_ext_code_expires', { 0: time(code.data.expiresAt) })}
            </p>
          </div>
        ) : null}
        {code.isError ? (
          <p role="alert" className="text-text-warning text-sm">
            {localize('com_ui_browser_ext_error')}
          </p>
        ) : null}
        <Button onClick={() => code.mutate()} disabled={code.isLoading}>
          {localize(code.data ? 'com_ui_browser_ext_new_code' : 'com_ui_browser_ext_get_code')}
        </Button>
        <div className="border-border-light border-t pt-4">
          <p className="text-text-secondary mb-2 text-xs">
            {localize('com_ui_browser_ext_sign_out_hint')}
          </p>
          <Button variant="outline" onClick={() => signOut.mutate()} disabled={signOut.isLoading}>
            {localize('com_ui_browser_ext_sign_out')}
          </Button>
          {signOut.data ? (
            <p role="status" className="text-text-secondary mt-2 text-xs">
              {localize('com_ui_browser_ext_signed_out', { 0: signOut.data.removed })}
            </p>
          ) : null}
        </div>
      </section>
    </main>
  );
}
