import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayer, type AudioPlaybackEvent } from '../src/audio/audio-player';

function playback() {
  vi.useFakeTimers();
  const sources: { onended?: () => void }[] = [];
  const clock = { time: 0 };
  vi.stubGlobal(
    'AudioContext',
    class {
      get currentTime() {
        return clock.time;
      }
      createBuffer(_: number, length: number, rate: number) {
        return { duration: length / rate, getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        const source = { connect() {}, start() {}, stop() {}, disconnect() {}, onended: undefined };
        sources.push(source);
        return source;
      }
      async resume() {}
    },
  );
  const events: AudioPlaybackEvent[] = [];
  const player = new AudioPlayer(16000, (e) => events.push(e));
  const push = (messageId: string) =>
    player.enqueue({
      messageId,
      chunkIndex: 0,
      sampleRate: 24000,
      audio: Buffer.alloc(4800 * 2).toString('base64'),
    });
  return { player, clock, sources, events, push };
}

describe('WebSocket playback clock', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('resumes after an audio gap without losing a chunk or advancing through silence', () => {
    const { player, clock, sources, events, push } = playback();
    push('a');
    clock.time = 0.2;
    sources[0].onended!();
    vi.advanceTimersByTime(540);
    clock.time = 0.74;
    expect(player.getAudioElapsedForMessage('a')).toBeCloseTo(0.2);
    push('a');
    expect(sources).toHaveLength(2);
    clock.time += 0.08;
    expect(player.getAudioElapsedForMessage('a')).toBeCloseTo(0.28);
    sources[1].onended!();
    vi.advanceTimersByTime(1600);
    expect(events).toEqual([
      { type: 'started', messageId: 'a' },
      { type: 'complete', messageId: 'a' },
    ]);
    expect(player.getAudioElapsedForMessage('a')).toBe(0);
  });

  it('switches clocks on playback, never when the next response is enqueued', () => {
    const { player, clock, sources, events, push } = playback();
    push('a');
    clock.time = 0.1;
    push('b');
    expect(player.getAudioElapsedForMessage('a')).toBeCloseTo(0.1);
    expect(player.getAudioElapsedForMessage('b')).toBe(0);
    clock.time = 0.24; // browser has not yet dispatched onended
    expect(player.getAudioElapsedForMessage('a')).toBeCloseTo(0.2);
    sources[0].onended!();
    clock.time += 0.08;
    expect(player.getAudioElapsedForMessage('a')).toBe(0);
    expect(player.getAudioElapsedForMessage('b')).toBeCloseTo(0.08);
    expect(events.map((e) => e.type)).toEqual(['started', 'complete', 'started']);
    player.clear();
    expect(player.getAudioElapsedForMessage('b')).toBe(0);
  });
});
