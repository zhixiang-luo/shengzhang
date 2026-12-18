import { describe, expect, it } from 'vitest';

import { isFinalRecognitionPacket } from './voiceStreamState.js';

describe('voice stream packet flags', () => {
  it('accepts a final result without a sequence', () => {
    expect(isFinalRecognitionPacket(2, null)).toBe(true);
  });

  it('checks the sign of the final sequence', () => {
    expect(isFinalRecognitionPacket(3, -2)).toBe(true);
    expect(isFinalRecognitionPacket(3, 2)).toBe(false);
    expect(isFinalRecognitionPacket(3, null)).toBe(false);
  });

  it('keeps normal responses provisional', () => {
    expect(isFinalRecognitionPacket(0, null)).toBe(false);
    expect(isFinalRecognitionPacket(1, 2)).toBe(false);
  });
});
