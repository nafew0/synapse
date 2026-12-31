import { isTemporaryTurn } from './temporary';

const expiredAt = '2027-01-30T00:00:00.000Z';

describe('isTemporaryTurn', () => {
  it.each([true, 'true'])('is true when the request says %p', (isTemporary) => {
    expect(isTemporaryTurn({ body: { isTemporary } })).toBe(true);
  });

  it.each([undefined, null, {}, { body: {} }, { body: { isTemporary: false } }])(
    'is false for %p',
    (req) => {
      expect(isTemporaryTurn(req)).toBe(false);
    },
  );

  it('trusts the stored conversation when the request omits the flag', () => {
    expect(isTemporaryTurn({ body: {}, resolvedConversation: { isTemporary: true } })).toBe(true);
    expect(
      isTemporaryTurn({
        body: { isTemporary: false },
        resolvedConversation: { isTemporary: true },
      }),
    ).toBe(true);
  });

  it('counts an older conversation that stores only a deadline', () => {
    expect(isTemporaryTurn({ resolvedConversation: { expiredAt } })).toBe(true);
  });

  it('is false for a normal conversation that expires under a retention policy', () => {
    expect(isTemporaryTurn({ resolvedConversation: { isTemporary: false, expiredAt } })).toBe(
      false,
    );
  });
});
