import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen, fireEvent } from '@testing-library/react';
import { ErrorTypes, ViolationTypes, PublicErrorCodes } from 'librechat-data-provider';
import type { TAttachment } from 'librechat-data-provider';
import type { ContextType } from 'react';
import {
  getErrorSeverity,
  renderAppErrorText,
  renderAppErrorNotice,
  UNFINISHED_ERROR_CODE,
} from '../Error/friendly';
import { clearRecentErrors, getRecentErrors } from '~/utils/errors';
import translation from '~/locales/en/translation.json';
import { ChatContext } from '~/Providers/ChatContext';

/**
 * Resolves keys against the real English catalog rather than a stub, so a typed error whose
 * localization key is missing or misspelled fails here instead of reaching users as a raw key.
 */
jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string, options?: Record<string, string>): string => {
      const catalog = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const value = catalog[key] ?? key;
      return options?.[0] != null ? value.replace('{{0}}', options[0]) : value;
    },
}));

jest.mock('~/hooks/Conversations/useGetAddedConvo', () => ({
  __esModule: true,
  default: () => () => null,
}));

jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  AttachmentGroup: ({ attachments }: { attachments: Array<{ filename: string }> }) => (
    <ul data-testid="deliverables">
      {attachments.map((file) => (
        <li key={file.filename}>{file.filename}</li>
      ))}
    </ul>
  ),
}));

jest.mock('~/components/Report', () => ({
  ReportButton: ({ code, requestId }: { code?: string; requestId?: string }) => (
    <button data-testid="report" data-code={code} data-request-id={requestId} />
  ),
}));

const catalog = translation as Record<string, string>;
const requestId = '3f2a9c1e-7b44-4c3e-9a1d-0e5f6a7b8c9d';

type TChat = NonNullable<ContextType<typeof ChatContext>>;

const renderError = (text: string, chat?: Partial<TChat>, attachments?: TAttachment[]) =>
  render(
    <RecoilRoot>
      <ChatContext.Provider value={(chat as TChat | undefined) ?? null}>
        <>{renderAppErrorText({ text, messageId: 'msg-1', attachments })}</>
      </ChatContext.Provider>
    </RecoilRoot>,
  );

beforeEach(() => clearRecentErrors());

describe('renderAppErrorText', () => {
  it('renders the generic message for legacy raw provider text', () => {
    const raw =
      'An error occurred while processing the request: 429 Rate limit reached for gpt-x in organization org-abc';
    const { container } = renderError(raw);

    expect(screen.getByText(catalog.com_error_title_unknown)).toBeInTheDocument();
    expect(screen.getByText(catalog.com_error_chat_unknown)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/org-abc|gpt-x|429/);
  });

  it('never renders text embedded in a typed error payload', () => {
    const payload = JSON.stringify({ type: ErrorTypes.GOOGLE_ERROR, info: 'gpt-x org-abc' });
    const { container } = renderError(payload);

    expect(screen.getByText(catalog.com_error_chat_unknown)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/org-abc|gpt-x/);
  });

  it('does not name the model or provider for an illegal model request', () => {
    const payload = JSON.stringify({
      type: ViolationTypes.ILLEGAL_MODEL_REQUEST,
      info: 'openAI|gpt-x',
    });
    const { container } = renderError(payload);

    expect(screen.getByText(catalog.com_error_chat_unavailable)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/gpt-x|openAI/i);
  });

  it.each([
    [PublicErrorCodes.SERVICE_BUSY, 'com_error_title_busy', 'com_error_chat_busy'],
    [PublicErrorCodes.SERVICE_UNAVAILABLE, 'com_error_title_offline', 'com_error_chat_offline'],
    [PublicErrorCodes.REQUEST_FAILED, 'com_error_title_rejected', 'com_error_chat_rejected'],
    [PublicErrorCodes.CONTEXT_TOO_LONG, 'com_error_title_too_long', 'com_error_context_too_long'],
    [
      PublicErrorCodes.OUTPUT_TOO_LONG,
      'com_error_title_output_too_long',
      'com_error_output_too_long',
    ],
    [
      ErrorTypes.TOOL_CALL_TRUNCATED,
      'com_error_title_output_too_long',
      'com_error_output_too_long',
    ],
    [PublicErrorCodes.TOOLS_UNAVAILABLE, 'com_error_title_tools', 'com_error_chat_tools'],
    [ErrorTypes.INPUT_LENGTH, 'com_error_title_too_long', 'com_error_context_too_long'],
    [ErrorTypes.REFUSAL, 'com_error_title_filtered', 'com_error_content_filtered'],
    [ErrorTypes.MODEL_RATE_LIMIT, 'com_error_title_busy', 'com_error_chat_busy'],
    ['concurrent', 'com_error_title_limit', 'com_error_concurrent_reply'],
    ['message_limit', 'com_error_title_limit', 'com_error_message_limit_reached'],
    [ViolationTypes.BAN, 'com_error_title_access', 'com_error_ban'],
    [ViolationTypes.TOKEN_BALANCE, 'com_error_title_limit', 'com_error_token_balance'],
    ['insufficient_quota', 'com_error_title_unavailable', 'com_error_chat_unavailable'],
    [UNFINISHED_ERROR_CODE, 'com_error_title_stopped', 'com_error_response_incomplete'],
  ])('explains %s with a title and a plain explanation', (code, title, body) => {
    renderError(JSON.stringify({ type: code }));
    expect(screen.getByText(catalog[title])).toBeInTheDocument();
    expect(screen.getByText(catalog[body])).toBeInTheDocument();
  });

  it("leaves a code the chat package states itself to the package's card", () => {
    expect(
      renderAppErrorText({ text: JSON.stringify({ type: ErrorTypes.FINAL_CONTEXT_OVERFLOW }) }),
    ).toBeNull();
  });

  it('replaces LangChain model-not-found attribution with the model-unavailable text', () => {
    const raw =
      'An error occurred while processing the request: 404 404 page not found Troubleshooting URL: https://docs.langchain.com/oss/javascript/langchain/errors/MODEL_NOT_FOUND/';
    const { container } = renderError(raw);

    expect(screen.getByText(catalog.com_error_chat_unavailable)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/langchain/i);
  });

  it('shows no code to the user but passes the request id to the report button', () => {
    const { container } = renderError(
      JSON.stringify({ type: PublicErrorCodes.SERVICE_BUSY, requestId }),
    );

    expect(container.textContent).not.toMatch(/3f2a9c1e|service_busy|Reference/);
    const report = screen.getByTestId('report');
    expect(report).toHaveAttribute('data-code', PublicErrorCodes.SERVICE_BUSY);
    expect(report).toHaveAttribute('data-request-id', requestId);
  });

  it('records the error once for issue reports', () => {
    renderError(JSON.stringify({ type: PublicErrorCodes.SERVICE_BUSY, requestId }));
    expect(getRecentErrors()).toEqual([
      expect.objectContaining({ code: PublicErrorCodes.SERVICE_BUSY, requestId }),
    ]);
  });

  it('hides "Try again" outside a chat', () => {
    renderError(JSON.stringify({ type: PublicErrorCodes.UNKNOWN }));
    expect(screen.queryByText(catalog.com_ui_try_again)).not.toBeInTheDocument();
  });

  it('regenerates the failed response on "Try again"', () => {
    const failed = { messageId: 'msg-1', parentMessageId: 'user-1', isCreatedByUser: false };
    const regenerate = jest.fn();
    renderError(JSON.stringify({ type: PublicErrorCodes.UNKNOWN }), {
      regenerate,
      isSubmitting: false,
      conversation: { endpoint: 'agents' } as TChat['conversation'],
      getMessages: () => [failed] as ReturnType<TChat['getMessages']>,
    });

    fireEvent.click(screen.getByText(catalog.com_ui_try_again));
    expect(regenerate).toHaveBeenCalledWith(failed, expect.any(Object));
  });

  it.each([
    PublicErrorCodes.MODEL_UNAVAILABLE,
    PublicErrorCodes.CONTEXT_TOO_LONG,
    ViolationTypes.TOKEN_BALANCE,
  ])('hides "Try again" for %s, where retrying cannot help', (code) => {
    renderError(JSON.stringify({ type: code }), {
      regenerate: jest.fn(),
      isSubmitting: false,
      conversation: { endpoint: 'agents' } as TChat['conversation'],
      getMessages: () => [],
    });
    expect(screen.queryByText(catalog.com_ui_try_again)).not.toBeInTheDocument();
  });

  it('hides "Try again" while a response is streaming', () => {
    renderError(JSON.stringify({ type: PublicErrorCodes.UNKNOWN }), {
      regenerate: jest.fn(),
      isSubmitting: true,
      conversation: { endpoint: 'agents' } as TChat['conversation'],
      getMessages: () => [],
    });
    expect(screen.queryByText(catalog.com_ui_try_again)).not.toBeInTheDocument();
  });

  describe('files produced before the error', () => {
    const attachments = [
      { file_id: 'f1', filename: 'Guide.docx', filepath: '/files/f1-v1', toolCallId: 't1' },
      { file_id: 'f2', filename: 'Guide.docx', filepath: '/files/f1-v2', toolCallId: 't9' },
    ] as unknown as TAttachment[];

    it('explains a step-limit stop and lists the latest version of each file', () => {
      renderError(
        JSON.stringify({ type: PublicErrorCodes.STEP_LIMIT, requestId }),
        undefined,
        attachments,
      );

      expect(screen.getByText(catalog.com_error_step_limit)).toBeInTheDocument();
      expect(screen.getByText(catalog.com_error_files_kept)).toBeInTheDocument();
      const items = screen.getAllByRole('listitem');
      expect(items).toHaveLength(1);
      expect(items[0]).toHaveTextContent('Guide.docx');
    });

    it('shows no file list when the run produced nothing', () => {
      renderError(JSON.stringify({ type: PublicErrorCodes.STEP_LIMIT }), undefined, []);
      expect(screen.queryByTestId('deliverables')).toBeNull();
    });
  });
});

describe('renderAppErrorNotice', () => {
  it('treats a usage limit as a notice, not a failure', () => {
    const text = JSON.stringify({ type: ErrorTypes.TOKEN_QUOTA_EXCEEDED, limitCode: 'WEEKLY_CAP' });
    expect(getErrorSeverity(text)).toBe('notice');
    expect(renderAppErrorNotice({ text })).not.toBeNull();
  });

  it('leaves an ordinary failure to the error box', () => {
    const text = JSON.stringify({ type: PublicErrorCodes.SERVICE_BUSY });
    expect(getErrorSeverity(text)).toBe('error');
    expect(renderAppErrorNotice({ text })).toBeNull();
  });
});
