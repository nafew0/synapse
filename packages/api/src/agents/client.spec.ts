import { ContentTypes } from 'librechat-data-provider';
import type { FileMark, TMessage } from 'librechat-data-provider';
import {
  prependMarks,
  prependQuotes,
  prependFileContext,
  applyAttachmentOnlyText,
  type FormattedMessageWithContent,
} from './client';
import { ATTACHMENT_ONLY_TEXT } from '~/files/context';
import { formatMarks } from '~/files/marks/prompt';

describe('prependFileContext', () => {
  it('prepends file context to string content', () => {
    const message: FormattedMessageWithContent = { content: 'Answer this question.' };

    prependFileContext(message, 'Attached file text');

    expect(message.content).toBe('Attached file text\nAnswer this question.');
  });

  it('prepends file context to the first text content part', () => {
    const message: FormattedMessageWithContent = {
      content: [
        { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
        { type: ContentTypes.TEXT, text: 'Answer this question.' },
      ],
    };

    prependFileContext(message, 'Attached file text');

    expect(Array.isArray(message.content)).toBe(true);
    if (!Array.isArray(message.content)) {
      throw new Error('Expected array content');
    }
    expect(message.content[1].text).toBe('Attached file text\nAnswer this question.');
    expect(message.content[0]).toEqual({
      type: ContentTypes.IMAGE_URL,
      image_url: { url: 'data:image/png;base64,abc' },
    });
  });

  it('adds a text content part when an array has no text part', () => {
    const message: FormattedMessageWithContent = {
      content: [{ type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } }],
    };

    prependFileContext(message, 'Attached file text');

    expect(message.content).toEqual([
      { type: ContentTypes.TEXT, text: 'Attached file text' },
      { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
    ]);
  });

  it('leaves content unchanged when file context is empty', () => {
    const message: FormattedMessageWithContent = { content: 'Answer this question.' };

    prependFileContext(message, '');

    expect(message.content).toBe('Answer this question.');
  });
});

describe('prependQuotes', () => {
  it('prepends a single quote as a blockquote to string content', () => {
    const message: FormattedMessageWithContent = { content: 'Explain this.' };

    prependQuotes(message, ['the selected text']);

    expect(message.content).toBe('> the selected text\n\nExplain this.');
  });

  it('separates multiple quotes with a blank line', () => {
    const message: FormattedMessageWithContent = { content: 'Compare these.' };

    prependQuotes(message, ['first', 'second']);

    expect(message.content).toBe('> first\n\n> second\n\nCompare these.');
  });

  it('prepends to the first text part of array content, leaving other parts intact', () => {
    const message: FormattedMessageWithContent = {
      content: [
        { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
        { type: ContentTypes.TEXT, text: 'Explain this.' },
      ],
    };

    prependQuotes(message, ['excerpt']);

    if (!Array.isArray(message.content)) {
      throw new Error('Expected array content');
    }
    expect(message.content[1].text).toBe('> excerpt\n\nExplain this.');
    expect(message.content[0]).toEqual({
      type: ContentTypes.IMAGE_URL,
      image_url: { url: 'data:image/png;base64,abc' },
    });
  });

  it('adds a text part when an array has none', () => {
    const message: FormattedMessageWithContent = {
      content: [{ type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } }],
    };

    prependQuotes(message, ['excerpt']);

    expect(message.content).toEqual([
      { type: ContentTypes.TEXT, text: '> excerpt' },
      { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
    ]);
  });

  it('leaves content unchanged when there are no quotes', () => {
    const message: FormattedMessageWithContent = { content: 'Explain this.' };

    prependQuotes(message, []);
    expect(message.content).toBe('Explain this.');

    prependQuotes(message, null);
    expect(message.content).toBe('Explain this.');
  });
});

describe('prependMarks', () => {
  const marks: FileMark[] = [
    {
      kind: 'cells',
      file_id: 'f1',
      sheet: 'Sheet1',
      range: 'B2:D9',
      note: 'Round to whole numbers',
      filename: 'plan.xlsx',
    },
  ];
  const block = formatMarks(marks);

  it('puts the block before string content', () => {
    const message: FormattedMessageWithContent = { content: 'Keep the colours.' };

    prependMarks(message, marks);

    expect(block).toContain('cells B2:D9 → "Round to whole numbers"');
    expect(message.content).toBe(`${block}\n\nKeep the colours.`);
  });

  it('is the whole content of a message with no text', () => {
    const message: FormattedMessageWithContent = { role: 'user', content: '' };

    prependMarks(message, marks);
    applyAttachmentOnlyText(message, [{ file_id: 'f1' }] as TMessage['files']);

    expect(message.content).toBe(block);
  });

  it('puts the block in the first text part, or adds one', () => {
    const image = { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } };
    const withText: FormattedMessageWithContent = {
      content: [image, { type: ContentTypes.TEXT, text: 'Go.' }],
    };
    const withoutText: FormattedMessageWithContent = { content: [image] };

    prependMarks(withText, marks);
    prependMarks(withoutText, marks);

    expect(withText.content).toEqual([image, { type: ContentTypes.TEXT, text: `${block}\n\nGo.` }]);
    expect(withoutText.content).toEqual([{ type: ContentTypes.TEXT, text: block }, image]);
  });

  it('leaves content unchanged without marks', () => {
    const message: FormattedMessageWithContent = { content: 'Hi.' };

    prependMarks(message, []);
    prependMarks(message, null);

    expect(message.content).toBe('Hi.');
  });
});

describe('applyAttachmentOnlyText', () => {
  const withFiles = [{ file_id: 'f1' }] as TMessage['files'];

  it('substitutes text for an empty user turn that carries files', () => {
    const message: FormattedMessageWithContent = { role: 'user', content: '' };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toBe(ATTACHMENT_ONLY_TEXT);
  });

  it('leaves a user turn that already has text alone', () => {
    const message: FormattedMessageWithContent = { role: 'user', content: 'Summarize it' };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toBe('Summarize it');
  });

  it('leaves content that quotes or file context already filled alone', () => {
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [{ type: ContentTypes.TEXT, text: 'Attached file text' }],
    };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toEqual([{ type: ContentTypes.TEXT, text: 'Attached file text' }]);
  });

  it('removes an empty text part before image parts without depending on files', () => {
    const images = [
      { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
      { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,def' } },
    ];
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [{ type: ContentTypes.TEXT, text: '' }, ...images],
    };

    applyAttachmentOnlyText(message);

    expect(message.content).toEqual(images);
  });

  it('removes an empty text part after image parts', () => {
    const image = { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } };
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [image, { type: ContentTypes.TEXT, text: '' }],
    };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toEqual([image]);
  });

  it('removes whitespace-only text parts from user content arrays', () => {
    const image = { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } };
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [{ type: ContentTypes.TEXT, text: '   ' }, image],
    };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toEqual([image]);
  });

  it('removes malformed text parts without text', () => {
    const image = { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } };
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [{ type: ContentTypes.TEXT }, image],
    };

    applyAttachmentOnlyText(message);

    expect(message.content).toEqual([image]);
  });

  it('substitutes attachment text when an array becomes empty', () => {
    const message: FormattedMessageWithContent = {
      role: 'user',
      content: [{ type: ContentTypes.TEXT, text: '' }],
    };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toBe(ATTACHMENT_ONLY_TEXT);
  });

  it('leaves non-empty text and image content arrays alone', () => {
    const content = [
      { type: ContentTypes.TEXT, text: 'hi' },
      { type: ContentTypes.IMAGE_URL, image_url: { url: 'data:image/png;base64,abc' } },
    ];
    const message: FormattedMessageWithContent = { role: 'user', content };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toEqual(content);
  });

  it('ignores turns without files', () => {
    const message: FormattedMessageWithContent = { role: 'user', content: '' };

    applyAttachmentOnlyText(message, []);
    expect(message.content).toBe('');

    applyAttachmentOnlyText(message, null);
    expect(message.content).toBe('');
  });

  it('ignores non-user turns', () => {
    const message: FormattedMessageWithContent = { role: 'assistant', content: '' };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toBe('');
  });

  it('leaves empty assistant text parts unchanged', () => {
    const content = [{ type: ContentTypes.TEXT, text: '' }];
    const message: FormattedMessageWithContent = { role: 'assistant', content };

    applyAttachmentOnlyText(message, withFiles);

    expect(message.content).toEqual(content);
  });
});
