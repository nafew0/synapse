import { act, fireEvent, render, screen } from '@testing-library/react';
import type { TSkillDraft, TGenerateSkillDraft } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import GenerateSkillDialog from '../GenerateSkillDialog';

type MutationCallbacks = {
  onSuccess?: (draft: TSkillDraft) => void;
  onError?: (error: unknown) => void;
};

const mockMutate = jest.fn();
const mockShowErrorToast = jest.fn();
let mockIsLoading = false;
let mockCallbacks: MutationCallbacks = {};

jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    Button: ({
      children,
      variant: _variant,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) =>
      React.createElement('button', props, children),
    Label: ({ children, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) =>
      React.createElement('label', props, children),
    Spinner: () => React.createElement('span', { 'data-testid': 'spinner' }),
    OGDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? React.createElement(React.Fragment, null, children) : null,
    OGDialogContent: ({ children }: { children: ReactNode }) =>
      React.createElement('div', null, children),
    TextareaAutosize: React.forwardRef<
      HTMLTextAreaElement,
      React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number; maxRows?: number }
    >(({ minRows: _minRows, maxRows: _maxRows, ...props }, ref) =>
      React.createElement('textarea', { ...props, ref }),
    ),
  };
});

jest.mock('~/data-provider', () => ({
  useGenerateSkillDraftMutation: (callbacks: MutationCallbacks) => {
    mockCallbacks = callbacks;
    return { mutate: mockMutate, isLoading: mockIsLoading, reset: jest.fn() };
  },
}));

jest.mock('~/hooks/useErrorToast', () => () => mockShowErrorToast);

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const DRAFT: TSkillDraft = {
  name: 'meeting-minutes',
  description: 'Turns notes into minutes.',
  body: '# Meeting minutes\n\n## Steps\n1. Read the notes.',
};

function renderDialog() {
  const onAccept = jest.fn();
  const setIsOpen = jest.fn();
  const utils = render(
    <GenerateSkillDialog isOpen={true} setIsOpen={setIsOpen} onAccept={onAccept} />,
  );
  return { ...utils, onAccept, setIsOpen };
}

function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { selector: 'textarea' }), {
    target: { value },
  });
}

describe('GenerateSkillDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsLoading = false;
    mockCallbacks = {};
  });

  it('keeps Generate disabled until a description is entered', () => {
    renderDialog();
    const submit = screen.getByRole('button', { name: 'com_ui_skill_generate_submit' });
    expect(submit).toBeDisabled();
    typeInto('com_ui_skill_generate_prompt', 'Turn notes into minutes');
    expect(submit).toBeEnabled();
  });

  it('sends the prompt and one example per line', () => {
    renderDialog();
    typeInto('com_ui_skill_generate_prompt', '  Turn notes into minutes ');
    typeInto('com_ui_skill_generate_examples', 'minutes please\n\n  write minutes  ');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_skill_generate_submit' }));
    expect(mockMutate).toHaveBeenCalledWith<[TGenerateSkillDraft]>({
      prompt: 'Turn notes into minutes',
      examples: ['minutes please', 'write minutes'],
    });
  });

  it('shows a spinner and locks the form while drafting', () => {
    mockIsLoading = true;
    renderDialog();
    expect(screen.getByTestId('spinner')).toBeInTheDocument();
    expect(
      screen.getByLabelText('com_ui_skill_generate_prompt', { selector: 'textarea' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: /com_ui_skill_generating/ })).toBeDisabled();
  });

  it('shows the draft, revises it with feedback, then hands it over', () => {
    const { rerender, onAccept, setIsOpen } = renderDialog();
    typeInto('com_ui_skill_generate_prompt', 'Turn notes into minutes');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_skill_generate_submit' }));
    act(() => mockCallbacks.onSuccess?.(DRAFT));
    rerender(<GenerateSkillDialog isOpen={true} setIsOpen={setIsOpen} onAccept={onAccept} />);

    expect(screen.getByText('meeting-minutes')).toBeInTheDocument();
    expect(screen.getByText(/1\. Read the notes\./)).toBeInTheDocument();

    typeInto('com_ui_skill_generate_feedback', 'Add a table');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_skill_generate_refine' }));
    expect(mockMutate).toHaveBeenLastCalledWith({
      prompt: 'Turn notes into minutes',
      draft: DRAFT,
      feedback: 'Add a table',
    });

    typeInto('com_ui_skill_generate_feedback', '');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_skill_generate_use' }));
    expect(onAccept).toHaveBeenCalledWith(DRAFT);
    expect(setIsOpen).toHaveBeenCalledWith(false);
  });

  it('shows an error toast when drafting fails', () => {
    renderDialog();
    const error = new Error('502');
    act(() => mockCallbacks.onError?.(error));
    expect(mockShowErrorToast).toHaveBeenCalledWith(error, 'com_ui_skill_generate_error');
  });
});
