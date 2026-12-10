import { describe, expect, it } from 'vitest';

import {
  AUDIO_GAP_TOPIC,
  readAudioGapPacket,
  readInboundAudioStats,
} from '../src/voice/livekit-voice';

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('estuary.audio_gap packets (contract 1.65)', () => {
  it('uses the contract topic', () => {
    expect(AUDIO_GAP_TOPIC).toBe('estuary.audio_gap');
  });

  it('reads an opening packet', () => {
    expect(readAudioGapPacket(encode({
      message_id: 'm1', at_ms: 15230, silence_ms: 0, final: false,
    }))).toEqual({ messageId: 'm1', atMs: 15230, silenceMs: 0, final: false });
  });

  it('reads a final packet', () => {
    expect(readAudioGapPacket(encode({
      message_id: 'm1', at_ms: 15230, silence_ms: 440, final: true,
    }))).toEqual({ messageId: 'm1', atMs: 15230, silenceMs: 440, final: true });
  });

  it('rejects malformed packets instead of throwing', () => {
    expect(readAudioGapPacket(new TextEncoder().encode('not json'))).toBeNull();
    expect(readAudioGapPacket(encode({ at_ms: 10, silence_ms: 0 }))).toBeNull();
    expect(readAudioGapPacket(encode({ message_id: 'm1', at_ms: -1 }))).toBeNull();
    expect(readAudioGapPacket(encode({ message_id: 'm1', at_ms: 'x' }))).toBeNull();
  });
});

describe('bot audio playback stats', () => {
  const report = (...entries: unknown[]) => new Map(entries.map((e, i) => [String(i), e]));

  it('reads jitter-buffer counters from the audio inbound-rtp entry', () => {
    const stats = readInboundAudioStats(report(
      { type: 'transport', kind: 'audio' },
      { type: 'inbound-rtp', kind: 'video', packetsReceived: 900 },
      {
        type: 'inbound-rtp',
        kind: 'audio',
        packetsReceived: 1571,
        totalSamplesReceived: 1_538_400,
        totalSamplesDuration: 32.05,
        concealedSamples: 22_108,
        silentConcealedSamples: 7_920,
        insertedSamplesForDeceleration: 16_134,
        removedSamplesForAcceleration: 4_025,
        jitterBufferDelay: 96_019.2,
        jitterBufferEmittedCount: 1_504_320,
      },
    ), 1234);
    expect(stats).toEqual({
      sampleRate: 48000,
      totalSamplesReceived: 1_538_400,
      totalSamplesDuration: 32.05,
      concealedSamples: 22_108,
      silentConcealedSamples: 7_920,
      insertedSamplesForDeceleration: 16_134,
      removedSamplesForAcceleration: 4_025,
      jitterBufferDelay: 96_019.2,
      jitterBufferEmittedCount: 1_504_320,
      readAtMs: 1234,
    });
  });

  it('treats counters a browser does not report as zero', () => {
    const stats = readInboundAudioStats(report(
      { type: 'inbound-rtp', kind: 'audio', packetsReceived: 3, concealedSamples: 480 },
    ), 0);
    expect(stats).toMatchObject({
      sampleRate: 48000,
      concealedSamples: 480,
      insertedSamplesForDeceleration: 0,
      removedSamplesForAcceleration: 0,
    });
  });

  it('returns null without an audio inbound-rtp entry', () => {
    expect(readInboundAudioStats(report({ type: 'outbound-rtp', kind: 'audio' }), 0)).toBeNull();
  });
});
