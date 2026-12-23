import { act, renderHook } from '@testing-library/react';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react';
import type { MutableRefObject } from 'react';
import useMarkChannel from '../useMarkChannel';

const envelope = { source: 'lc-mark', version: 1 };
const ready = { ...envelope, type: 'ready', kinds: ['cells'] };
const place = { kind: 'cells', sheet: 'Sheet1', range: 'B2:D9' };
const selected = { ...envelope, type: 'selection', mark: place, commit: true };

function setup(content = '<html>1</html>') {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const page = iframe.contentWindow as Window;
  const posted = jest.spyOn(page, 'postMessage').mockImplementation(() => undefined);
  const previewRef = {
    current: { clientId: 'preview', getClient: () => ({ iframe }) },
  } as unknown as MutableRefObject<SandpackPreviewRef | undefined>;
  const hook = renderHook(
    (props: { content: string }) => useMarkChannel({ previewRef, ...props }),
    {
      initialProps: { content },
    },
  );
  const receive = (data: object | string | null, source: Window = page) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data, source }));
    });
  return { ...hook, receive, posted, previewRef };
}

describe('useMarkChannel', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  it('follows the page: ready, selected, cleared', () => {
    const { result, receive } = setup();
    expect(result.current).toMatchObject({ ready: false, kinds: [], selection: null });

    receive(ready);
    expect(result.current).toMatchObject({ ready: true, kinds: ['cells'], selection: null });

    receive(selected);
    expect(result.current.selection).toEqual({ mark: place, commit: true });

    receive({ ...envelope, type: 'cleared' });
    expect(result.current.selection).toBeNull();
  });

  it('ignores every window but the preview, and any body that is not a mark message', () => {
    const { result, receive } = setup();
    const other = document.body.appendChild(document.createElement('iframe'));

    receive(ready, window);
    receive(ready, other.contentWindow as Window);
    receive({ ...ready, source: 'sandpack' });
    receive({ ...ready, kinds: ['everything'] });
    receive('ready');
    receive(null);
    expect(result.current.ready).toBe(false);

    receive(ready);
    receive({ ...selected, mark: { ...place, range: 'D9:B2' } });
    receive({ ...selected, mark: { ...place, sheet: 'x'.repeat(300) } });
    expect(result.current.selection).toBeNull();
  });

  it('ignores a selection before the page has announced itself', () => {
    const { result, receive } = setup();
    receive(selected);
    expect(result.current.selection).toBeNull();
  });

  it('sends with the channel fields, and repeats the lasting messages to a page that loads again', () => {
    const { result, receive, posted } = setup();
    const pins = { type: 'pins', items: [{ number: 1, mark: place }] };
    act(() => {
      result.current.send({ type: 'mode', on: true });
      result.current.send(pins as Parameters<typeof result.current.send>[0]);
      result.current.send({ type: 'focus', number: 1 });
    });
    expect(posted).toHaveBeenNthCalledWith(1, { ...envelope, type: 'mode', on: true }, '*');
    posted.mockClear();

    receive(ready);

    expect(posted.mock.calls.map(([message]) => message)).toEqual([
      { ...envelope, type: 'mode', on: true },
      { ...envelope, ...pins },
    ]);
  });

  it('keeps why a selection was refused until something else is selected', () => {
    const { result, receive } = setup();
    const refused = { ...envelope, type: 'refused', reason: 'outside_body' };
    receive(refused);
    expect(result.current.refused).toBeNull();

    receive(ready);
    receive({ ...refused, reason: 'other' });
    expect(result.current.refused).toBeNull();
    receive(refused);
    expect(result.current.refused).toEqual({ reason: 'outside_body' });
    receive({ ...envelope, type: 'cleared' });
    expect(result.current.refused).toBeNull();
    receive(refused);
    receive(selected);
    expect(result.current.refused).toBeNull();
  });

  it('is not ready again, and forgets highlights, once other content is shown', () => {
    const { result, receive, rerender, posted } = setup();
    receive(ready);
    act(() => result.current.send({ type: 'highlight', items: [] }));

    rerender({ content: '<html>2</html>' });
    expect(result.current.ready).toBe(false);
    receive(selected);
    expect(result.current.selection).toBeNull();

    posted.mockClear();
    receive(ready);
    expect(result.current.ready).toBe(true);
    expect(posted).not.toHaveBeenCalled();
  });

  it('stops listening when it goes away', () => {
    const remove = jest.spyOn(window, 'removeEventListener');
    const { unmount } = setup();
    unmount();
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
  });
});
