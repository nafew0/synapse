import { describeWriting } from '../writing';

/** Args as they stream: JSON whose string value is cut off mid-way. */
const streaming = (field: string, body: string): string =>
  `{"${field}": ${JSON.stringify(body).slice(0, -1)}`;

const spec = [
  "cd /mnt/data && cat > qa/spec.json <<'EOF'",
  '{',
  '  "pages": 1,',
  '  "blocks": [',
  '    {"type": "title", "text": "অফিস আদেশ", "underline": true},',
  '    {"type": "paragraph", "text": "Mr. Karim, Assistant Officer, is granted three days of earned leave", "align": "justify"},',
  '    {"type": "signature", "intro": "By order of the Registrar", "image": "/mnt/data/qa/sig1.png"',
].join('\n');

describe('describeWriting', () => {
  it('names the document part being written and quotes its latest words', () => {
    expect(describeWriting('bash_tool', streaming('command', spec))).toEqual({
      phase: 'com_ui_activity_writing_signature',
      snippet: 'By order of the Registrar',
    });
  });

  it('quotes Bangla text', () => {
    const upToTitle = spec.split('\n').slice(0, 5).join('\n');
    expect(describeWriting('bash_tool', streaming('command', upToTitle))).toEqual({
      phase: 'com_ui_activity_writing_title',
      snippet: 'অফিস আদেশ',
    });
  });

  it('reads the official-correspondence letter spec by its newest key', () => {
    const letter = [
      "cat > /mnt/data/qa/letter.json <<'EOF'",
      '{',
      '  "kind": "order",',
      '  "title": "অফিস আদেশ",',
      '  "subject": "অর্জিত ছুটি মঞ্জুর",',
      '  "body": [',
      '    "জনাব করিম, সহকারী অফিসার-কে অর্জিত ছুটি হিসেবে ৩ (তিন) দিন মঞ্জুর করা হলো।",',
    ].join('\n');
    expect(describeWriting('bash_tool', streaming('command', letter))).toEqual({
      phase: 'com_ui_activity_writing_paragraph',
      snippet: 'জনাব করিম, সহকারী অফিসার-কে অর্জিত ছুটি হিসেবে ৩ (তিন) দিন মঞ্জুর করা হলো।',
    });
  });

  it('reads a Python dict spec with single quotes', () => {
    const code = "spec = {'blocks': [{'type': 'heading', 'text': 'Leave details for staff'}";
    expect(describeWriting('execute_code', streaming('code', code))).toEqual({
      phase: 'com_ui_activity_writing_heading',
      snippet: 'Leave details for staff',
    });
  });

  it('reads code by its latest comment', () => {
    const code =
      'import docx\n# Build the leave table\nrows = []\nfor r in data:\n    rows.append(r)';
    expect(describeWriting('execute_code', streaming('code', code))).toEqual({
      phase: 'com_ui_activity_writing_script',
      snippet: 'Build the leave table',
    });
  });

  it('reads a file being created by its latest finished line', () => {
    const content =
      '# Notice\n\nThe campus network will be down on 15 November.\nPlease save your wor';
    expect(describeWriting('create_file', streaming('content', content))).toEqual({
      phase: 'com_ui_activity_writing_file',
      snippet: 'The campus network will be down on 15 November.',
    });
  });

  it('has nothing to say before any body has arrived', () => {
    expect(describeWriting('bash_tool', '{"comm')).toBeUndefined();
  });
});
