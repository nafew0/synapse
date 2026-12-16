import { render, screen } from '@testing-library/react';
import type { ExtendedFile } from '~/common';
import renderStagedFile from '../Staged';

jest.mock('../Tile', () => ({
  __esModule: true,
  default: ({ file }: { file: ExtendedFile }) => <div data-testid="tile">{file.filename}</div>,
}));

jest.mock('../Scan', () => ({
  __esModule: true,
  default: ({ progress }: { progress?: number }) => (
    <div data-testid="scan" data-progress={progress} />
  ),
}));

jest.mock('@librechat/chat/components', () => ({
  AttachmentImage: ({
    url,
    progressOverlay,
  }: {
    url?: string;
    progressOverlay?: React.ReactNode;
  }) => (
    <div data-testid="image" data-url={url}>
      {progressOverlay}
    </div>
  ),
}));

jest.mock('~/utils', () => ({
  getCachedPreview: jest.fn(() => undefined),
}));

const makeFile = (overrides: Partial<ExtendedFile>): ExtendedFile =>
  ({
    file_id: 'file-1',
    filename: 'report.pdf',
    type: 'application/pdf',
    size: 1024,
    progress: 0.4,
    ...overrides,
  }) as ExtendedFile;

describe('renderStagedFile', () => {
  it('draws a non-image file as a page tile', () => {
    render(<>{renderStagedFile(makeFile({}), jest.fn())}</>);
    expect(screen.getByTestId('tile')).toHaveTextContent('report.pdf');
    expect(screen.queryByTestId('image')).not.toBeInTheDocument();
  });

  it('draws an image with the scan overlay in place of the progress ring', () => {
    const file = makeFile({ type: 'image/png', filename: 'a.png', preview: 'blob:a' });
    render(<>{renderStagedFile(file, jest.fn())}</>);
    expect(screen.getByTestId('image')).toHaveAttribute('data-url', 'blob:a');
    expect(screen.getByTestId('scan')).toHaveAttribute('data-progress', '0.4');
  });

  it('keeps an SVG on the tile, since it is not drawn as a picture', () => {
    render(<>{renderStagedFile(makeFile({ type: 'image/svg+xml' }), jest.fn())}</>);
    expect(screen.getByTestId('tile')).toBeInTheDocument();
  });
});
