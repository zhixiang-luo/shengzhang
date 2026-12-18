// The ASR protocol distinguishes a final packet from a definite utterance.
// The deployed bigmodel endpoint also sends 0x93 with a positive sequence
// (observed 0x91/12 -> 0x93/13). Never promote 0x91 or a bare socket close.
// The session separately requires an explicit stop and a valid final payload.
export function isFinalRecognitionPacket(flags: number, sequence: number | null): boolean {
  return (flags === 2 && sequence === null) || (flags === 3 && sequence !== null && sequence !== 0);
}
