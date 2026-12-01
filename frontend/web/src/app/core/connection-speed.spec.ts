import { classifySpeed } from './connection-speed';

describe('connection speed', () => {
  it('is fast when the server answers quickly', () => {
    expect(classifySpeed([120, 300, 250], 'slow')).toBe('fast');
  });

  it('is slow when the server answers slowly or not at all', () => {
    expect(classifySpeed([1600, 5000, 400], 'fast')).toBe('slow');
  });

  it('keeps the previous answer between the limits', () => {
    expect(classifySpeed([1000, 1100, 900], 'fast')).toBe('fast');
    expect(classifySpeed([1000, 1100, 900], 'slow')).toBe('slow');
  });

  it('ignores one slow answer among fast ones', () => {
    expect(classifySpeed([200, 5000, 250], 'fast')).toBe('fast');
  });

  it('keeps the previous answer with nothing measured yet', () => {
    expect(classifySpeed([], 'slow')).toBe('slow');
  });
});
