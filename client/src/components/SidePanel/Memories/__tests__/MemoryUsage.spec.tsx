import { render, screen } from 'test/layout-test-utils';
import MemoryUsage from '../MemoryUsage';

describe('MemoryUsage', () => {
  it.each([
    [79, 'text-text-primary'],
    [80, 'text-status-warning'],
    [100, 'text-status-error'],
    [140, 'text-status-error'],
  ])('at %i%% uses %s', (percentage, tone) => {
    render(<MemoryUsage percentage={percentage} tokenLimit={2000} totalTokens={10} />);
    expect(screen.getByTestId('memory-usage-value')).toHaveClass(tone);
  });
});
