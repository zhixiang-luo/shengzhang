// The ASR protocol distinguishes a final packet from a definite utterance.
// 0b0010 has no sequence. 0b0011 carries the final negative sequence.
export function isFinalRecognitionPacket(flags: number, sequence: number | null): boolean {
  return (flags === 2 && sequence === null) || (flags === 3 && sequence !== null && sequence < 0);
}
