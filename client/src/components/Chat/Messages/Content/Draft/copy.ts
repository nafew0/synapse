const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Copies a draft as plain text and as HTML, so pasting into Word or a mail client keeps its
 * paragraphs, lists and bold. The HTML is the card's own rendered body, already sanitised by
 * the Markdown renderer. Falls back to plain text where the browser cannot write HTML.
 */
export async function copyDraft(body: HTMLElement, subject?: string): Promise<void> {
  const plain = `${subject ? `Subject: ${subject}\n\n` : ''}${(body.innerText ?? body.textContent ?? '').trim()}`;
  const html = `${subject ? `<p><strong>Subject:</strong> ${escapeHtml(subject)}</p>` : ''}${body.innerHTML}`;
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return;
    } catch {
      /* Some browsers refuse HTML without a user-activation grant; plain text still works. */
    }
  }
  await navigator.clipboard.writeText(plain);
}
