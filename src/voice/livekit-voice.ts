import type {
  AudioProcessingOptions,
  AudioPlaybackMetadata,
  BotAudioGap,
  BotAudioPlaybackStats,
  VoiceManager,
  LiveKitTokenResponse,
  VoiceMode,
} from '../types';

/** LiveKit data topic carrying server-inserted audio gaps (SDK_CONTRACT 1.66). */
export const AUDIO_GAP_TOPIC = 'estuary.audio_gap';
import type { SocketManager } from '../connection/socket-manager';
import type { Logger } from '../utils/logger';
import { EstuaryError, ErrorCode } from '../errors';
import { PushToTalk, PTT_PAYLOAD } from './push-to-talk';

export class LiveKitVoiceManager implements VoiceManager {
  private socketManager: SocketManager;
  private logger: Logger;
  private room: any = null; // livekit-client Room (dynamically imported)
  private _isMuted = false;
  private _isSuppressed = false;
  private _isActive = false;
  private ptt: PushToTalk | null = null;
  private pttTrack: import('livekit-client').LocalAudioTrack | null = null;
  private pttTransmitting = false;
  private pttTrackUpdate: Promise<void> = Promise.resolve();
  private speakingStateCallback: ((
    speaking: boolean,
    metadata?: AudioPlaybackMetadata,
  ) => void) | null = null;
  private audioLevelCallback: ((level: number) => void) | null = null;
  private audioGapCallback: ((gap: BotAudioGap) => void) | null = null;
  // The bot's subscribed audio track (livekit-client RemoteAudioTrack), read
  // for jitter-buffer stats by getPlaybackStats().
  private botAudioTrack: any = null;

  // Audio level polling (via LiveKit's server-pushed participant.audioLevel)
  private botParticipant: any = null;
  private smoothedAudioLevel = 0;
  private audioLevelPollTimer: ReturnType<typeof setInterval> | null = null;
  private _isBotSpeaking = false;
  private speakingMetadata: AudioPlaybackMetadata = { transport: 'livekit' };

  constructor(
    socketManager: SocketManager,
    logger: Logger,
    private voiceMode: VoiceMode = 'continuous',
    private audioProcessing?: AudioProcessingOptions,
  ) {
    this.socketManager = socketManager;
    this.logger = logger;
  }

  get isMuted(): boolean {
    return this._isMuted;
  }

  get isActive(): boolean {
    return this._isActive;
  }

  get isPushToTalkActive(): boolean { return this.ptt?.isHeld ?? false; }

  async beginPushToTalk(): Promise<void> {
    if (!this._isActive || !this.ptt) {
      throw new EstuaryError(ErrorCode.VOICE_NOT_ACTIVE, 'PTT voice is not active');
    }
    await this.ptt.begin();
  }

  async endPushToTalk(): Promise<void> { await this.ptt?.end(); }

  setSpeakingStateCallback(
    cb: (speaking: boolean, metadata?: AudioPlaybackMetadata) => void,
  ): void {
    this.speakingStateCallback = cb;
  }

  setAudioLevelCallback(cb: (level: number) => void): void {
    this.audioLevelCallback = cb;
  }

  setAudioGapCallback(cb: (gap: BotAudioGap) => void): void {
    this.audioGapCallback = cb;
  }

  /** Jitter-buffer counters for the bot's audio track, or null before it is
   *  subscribed (or when the browser reports no inbound-rtp audio stats). */
  async getPlaybackStats(): Promise<BotAudioPlaybackStats | null> {
    const track = this.botAudioTrack;
    if (!track) return null;
    try {
      const receiver: RTCRtpReceiver | undefined = track.receiver;
      const report: RTCStatsReport | undefined = receiver
        ? await receiver.getStats()
        : await track.getRTCStatsReport?.();
      return report ? readInboundAudioStats(report, performance.now()) : null;
    } catch {
      return null;
    }
  }

  async start(): Promise<void> {
    if (this._isActive) {
      throw new EstuaryError(ErrorCode.VOICE_ALREADY_ACTIVE, 'Voice is already active');
    }

    let Room: any;
    let RoomEvent: any;
    let Track: any;
    let createLocalAudioTrack: typeof import('livekit-client').createLocalAudioTrack;
    try {
      const lk = await import('livekit-client');
      Room = lk.Room;
      RoomEvent = lk.RoomEvent;
      Track = lk.Track;
      createLocalAudioTrack = lk.createLocalAudioTrack;
    } catch {
      throw new EstuaryError(
        ErrorCode.LIVEKIT_UNAVAILABLE,
        'livekit-client package is not installed',
      );
    }

    // Request token from server
    const tokenData = await this.requestToken();

    // Create and configure room
    this.room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: this.micCaptureOptions(),
    });

    // Handle remote audio tracks (bot audio)
    this.room.on(RoomEvent.TrackSubscribed, (
      track: any,
      _publication: any,
      participant: any,
    ) => {
      if (track.kind === Track.Kind.Audio) {
        this.logger.debug('Bot audio track subscribed from', participant.identity);
        this.botAudioTrack = track;
        const audioElement = track.attach();
        audioElement.autoplay = true;
        audioElement.style.display = 'none';
        if (typeof document !== 'undefined') {
          document.body.appendChild(audioElement);
        }
        audioElement.play().catch(() => {});

        // Store bot participant for audio level polling via participant.audioLevel
        this.botParticipant = participant;
        if (this._isBotSpeaking) {
          this.startAudioLevelPolling();
        }
      }
    });

    this.room.on(RoomEvent.TrackUnsubscribed, (track: any) => {
      if (track.kind === Track.Kind.Audio) {
        this.stopAudioLevelPolling();
        this.botParticipant = null;
        if (this.botAudioTrack === track) this.botAudioTrack = null;
        this.smoothedAudioLevel = 0;
        track.detach().forEach((el: HTMLMediaElement) => el.remove());
      }
    });

    this.room.on(RoomEvent.Disconnected, () => {
      this.logger.debug('LiveKit room disconnected');
      this._isActive = false;
      this.disposePtt();
      this._isBotSpeaking = false;
      this.stopAudioLevelPolling();
      this.botParticipant = null;
      this.botAudioTrack = null;
      this.smoothedAudioLevel = 0;
      this.speakingStateCallback?.(false, this.speakingMetadata);
    });

    // Server-inserted silence in a reply's audio (estuary.audio_gap). Data
    // packets skip the jitter buffer, so a gap normally arrives before it is heard.
    this.room.on(RoomEvent.DataReceived, (
      payload: Uint8Array,
      participant: any,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic !== AUDIO_GAP_TOPIC) return;
      if (participant && participant === this.room?.localParticipant) return;
      const gap = readAudioGapPacket(payload);
      if (gap) this.audioGapCallback?.(gap);
    });

    // Connect to room
    try {
      await this.room.connect(tokenData.url, tokenData.token);
      this.logger.debug('Connected to LiveKit room:', tokenData.room);
    } catch (err) {
      this.room = null;
      const reason = err instanceof Error ? `: ${err.message}` : '';
      throw new EstuaryError(
        ErrorCode.CONNECTION_FAILED,
        `Failed to connect to LiveKit room${reason}`,
        err,
      );
    }

    // Listen for participant attribute changes (speaking state from backend)
    this.room.on(RoomEvent.ParticipantAttributesChanged,
      (changedAttributes: Record<string, string>, participant: any) => {
        if (participant === this.room?.localParticipant) return;
        const participantAttributes = participant?.attributes ?? {};
        const metadata = readLiveKitPlaybackMetadata(
          changedAttributes,
          participantAttributes,
        );
        const messageChanged = Object.prototype.hasOwnProperty.call(
          changedAttributes,
          'estuary.message_id',
        );
        if (
          messageChanged
          && metadata.messageId !== this.speakingMetadata.messageId
        ) {
          // Do not leak the previous utterance's TTS mark into a new message
          // if an older gateway omitted the optional timestamp attribute.
          this.speakingMetadata = metadata;
        } else {
          this.speakingMetadata = { ...this.speakingMetadata, ...metadata };
        }
        const state =
          changedAttributes['estuary.state']
          ?? participantAttributes['estuary.state'];
        const stateChanged = Object.prototype.hasOwnProperty.call(
          changedAttributes,
          'estuary.state',
        );
        if (state === 'speaking' && (stateChanged || messageChanged)) {
          this._isBotSpeaking = true;
          this.speakingStateCallback?.(true, this.speakingMetadata);
          this.startAudioLevelPolling();
        } else if (state === 'idle' && stateChanged) {
          this._isBotSpeaking = false;
          this.stopAudioLevelPolling();
          this.speakingStateCallback?.(false, this.speakingMetadata);
          this.audioLevelCallback?.(0);
        }
      }
    );

    // Enable microphone
    try {
      if (this.voiceMode === 'push_to_talk') {
        // Mute BEFORE publishing: setMicrophoneEnabled(true) would briefly
        // transmit while startVoice() is only preparing the call.
        this.pttTrack = await createLocalAudioTrack(this.micCaptureOptions());
        await this.pttTrack.mute();
        await this.room.localParticipant.publishTrack(this.pttTrack, {
          source: Track.Source.Microphone, stopMicTrackOnMute: false,
        });
      } else {
        await this.room.localParticipant.setMicrophoneEnabled(true);
      }
      this.logger.debug('Microphone enabled');
    } catch (err) {
      this.disposePtt();
      this.room.disconnect();
      this.room = null;
      const reason = err instanceof Error ? `: ${err.message}` : '';
      throw new EstuaryError(
        ErrorCode.MICROPHONE_DENIED,
        `Failed to enable microphone${reason}`,
        err,
      );
    }

    // Notify backend and wait for it to confirm LiveKit audio routing is ready
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.socketManager.off('livekitConnected', onReady);
        // Don't fail — proceed anyway, audio may route via Socket.IO fallback
        this.logger.warn('Timed out waiting for livekit_ready, proceeding');
        resolve();
      }, 5000);

      const onReady = () => {
        clearTimeout(timeout);
        resolve();
      };
      this.socketManager.once('livekitConnected', onReady);
      this.socketManager.emitEvent('livekit_join', {
        room: tokenData.room,
        ...(this.voiceMode === 'push_to_talk' ? PTT_PAYLOAD : {}),
      });
    });

    this._isActive = true;
    if (this.voiceMode === 'push_to_talk') {
      this.ptt = new PushToTalk(this.socketManager, (enabled) => {
        this.pttTransmitting = enabled;
        return this.updatePttTrack();
      });
    }
    this.logger.debug('LiveKit voice started');
  }

  async stop(): Promise<void> {
    if (!this._isActive) return;

    this._isActive = false;
    const closed = this.disposePtt();

    try {
      this.socketManager.emitEvent('livekit_leave');
    } catch {
      // May not be connected
    }

    this._isBotSpeaking = false;
    this.stopAudioLevelPolling();
    this.botParticipant = null;
    this.botAudioTrack = null;
    this.smoothedAudioLevel = 0;

    // Fire final "stopped" if bot was considered speaking
    this.speakingStateCallback?.(false, this.speakingMetadata);

    if (this.room) {
      // Stop local tracks
      for (const [, publication] of this.room.localParticipant.trackPublications) {
        if (publication.track) {
          publication.track.stop();
        }
      }
      this.room.disconnect();
      this.room = null;
    }

    this._isActive = false;
    this._isMuted = false;
    this._isSuppressed = false;
    this.logger.debug('LiveKit voice stopped');
    await closed;
  }

  toggleMute(): void {
    if (!this._isActive || !this.room) return;
    this._isMuted = !this._isMuted;
    this.updateTrackEnabled();
    this.logger.debug('Mute toggled:', this._isMuted);
  }

  setSuppressed(suppressed: boolean): void {
    this._isSuppressed = suppressed;
    this.updateTrackEnabled();
    this.logger.debug('Audio suppression:', suppressed ? 'on' : 'off');
  }

  dispose(): void {
    this._isActive = false;
    this.disposePtt();
    this.speakingStateCallback = null;
    this.audioLevelCallback = null;
    this.audioGapCallback = null;
    this._isBotSpeaking = false;
    this.stopAudioLevelPolling();
    this.botParticipant = null;
    this.botAudioTrack = null;
    this.smoothedAudioLevel = 0;
    this.speakingMetadata = { transport: 'livekit' };

    if (this.room) {
      this.room.disconnect();
      this.room = null;
    }
    this._isActive = false;
    this._isMuted = false;
    this._isSuppressed = false;
  }

  /** Apply the current mute/suppress state to the outgoing mic audio.
   *  Two layers. First gate the raw MediaStreamTrack (synchronous, purely
   *  local) so no audio leaves the device even if signaling stalls. Then
   *  setMicrophoneEnabled() — in livekit-client v2 this mutes/unmutes the
   *  existing publication (it does NOT unpublish) and signals the state to
   *  the room, which is the authoritative mute the server sees. The raw
   *  gate alone proved unreliable: with the flag flipped and the icon
   *  showing muted, live audio still reached server-side STT. */
  private updateTrackEnabled(): void {
    if (!this.room) return;
    if (this.voiceMode === 'push_to_talk') {
      void this.updatePttTrack().catch((err: unknown) => {
        this.logger.warn('PTT microphone update failed:', err);
      });
      return;
    }
    const enabled = !this._isMuted && !this._isSuppressed;

    let gated = 0;
    const publications = this.room.localParticipant.audioTrackPublications;
    if (publications) {
      for (const [, publication] of publications) {
        if (publication.track?.mediaStreamTrack) {
          publication.track.mediaStreamTrack.enabled = enabled;
          gated++;
        }
      }
    }
    this.logger.debug(`Mic ${enabled ? 'enabled' : 'disabled'}: gated ${gated} local track(s)`);

    this.room.localParticipant.setMicrophoneEnabled(enabled).catch((err: unknown) => {
      this.logger.warn('setMicrophoneEnabled failed; relying on local track gate:', err);
    });
  }

  private updatePttTrack(): Promise<void> {
    const track = this.pttTrack;
    const room = this.room;
    if (!track || !room) return Promise.resolve();
    const enabled = () => this._isActive && this.pttTransmitting && !this._isMuted && !this._isSuppressed;
    // Disable locally right away on release, while any older unmute is pending.
    track.mediaStreamTrack.enabled = enabled();
    this.pttTrackUpdate = this.pttTrackUpdate.catch(() => {}).then(async () => {
      if (track !== this.pttTrack || room !== this.room || !this._isActive) return;
      try {
        await room.localParticipant.setMicrophoneEnabled(enabled());
      } finally {
        if (track !== this.pttTrack || room !== this.room || !this._isActive) {
          track.stop();
        } else {
          track.mediaStreamTrack.enabled = enabled();
        }
      }
    });
    return this.pttTrackUpdate;
  }

  private disposePtt(): Promise<void> | undefined {
    const closed = this.ptt?.dispose();
    this.ptt = null;
    this.pttTransmitting = false;
    if (this.pttTrack) {
      this.pttTrack.mediaStreamTrack.enabled = false;
      this.pttTrack.stop();
      this.pttTrack = null;
    }
    return closed;
  }

  // ─── Audio Level Polling (participant.audioLevel) ───────────────

  private startAudioLevelPolling(): void {
    if (this.audioLevelPollTimer !== null) return;
    if (!this.botParticipant) return;

    // EMA smoothing: alpha=0.35 at 30fps reaches ~87% of step change in ~165ms
    const alpha = 0.35;

    this.audioLevelPollTimer = setInterval(() => {
      if (!this.botParticipant) {
        this.stopAudioLevelPolling();
        return;
      }
      const raw = this.botParticipant.audioLevel ?? 0;
      this.smoothedAudioLevel += alpha * (raw - this.smoothedAudioLevel);
      this.audioLevelCallback?.(this.smoothedAudioLevel);
    }, 33);
  }

  private stopAudioLevelPolling(): void {
    if (this.audioLevelPollTimer !== null) {
      clearInterval(this.audioLevelPollTimer);
      this.audioLevelPollTimer = null;
    }
    this.smoothedAudioLevel = 0;
  }

  // ─── Private ────────────────────────────────────────────────────

  /** Mic DSP defaults follow WebRTC best practice (all on) for voice/STT;
   *  consumers feeding raw audio to a model (SARAH body anim) can disable
   *  AGC / noiseSuppression / voiceIsolation via config.audioProcessing while
   *  keeping echoCancellation. Each field defaults to true when unset. Shared by
   *  the room defaults and the push-to-talk track, which bypasses them. */
  private micCaptureOptions(): Required<AudioProcessingOptions> {
    return {
      echoCancellation: this.audioProcessing?.echoCancellation ?? true,
      noiseSuppression: this.audioProcessing?.noiseSuppression ?? true,
      autoGainControl: this.audioProcessing?.autoGainControl ?? true,
      voiceIsolation: this.audioProcessing?.voiceIsolation ?? true,
    };
  }

  private requestToken(): Promise<LiveKitTokenResponse> {
    return new Promise<LiveKitTokenResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.socketManager.onLiveKitToken(() => {}); // clear callback
        reject(new EstuaryError(
          ErrorCode.CONNECTION_TIMEOUT,
          'Timed out waiting for LiveKit token',
        ));
      }, 10000);

      this.socketManager.onLiveKitToken((data: LiveKitTokenResponse) => {
        clearTimeout(timeout);
        resolve(data);
      });

      this.socketManager.emitEvent('livekit_token', this.voiceMode === 'push_to_talk' ? PTT_PAYLOAD : undefined);
    });
  }
}

/** Parse one `estuary.audio_gap` data packet (UTF-8 JSON, snake_case wire).
 * Returns null for anything malformed. Exported for a pure unit test;
 * application code receives gaps through EstuaryClient's botAudioGap event. */
export function readAudioGapPacket(payload: Uint8Array | string): BotAudioGap | null {
  let wire: unknown;
  try {
    const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
    wire = JSON.parse(text);
  } catch {
    return null;
  }
  if (!wire || typeof wire !== 'object') return null;
  const w = wire as Record<string, unknown>;
  const atMs = Number(w.at_ms);
  const silenceMs = Number(w.silence_ms ?? 0);
  if (
    typeof w.message_id !== 'string'
    || !w.message_id
    || !Number.isFinite(atMs)
    || atMs < 0
    || !Number.isFinite(silenceMs)
    || silenceMs < 0
  ) {
    return null;
  }
  return {
    messageId: w.message_id,
    atMs,
    silenceMs,
    final: w.final === true,
  };
}

/** Pick the audio `inbound-rtp` entry from a receiver's stats report.
 * Exported for a pure unit test. */
export function readInboundAudioStats(
  report: { forEach(cb: (value: any) => void): void },
  readAtMs: number,
): BotAudioPlaybackStats | null {
  let inbound: any = null;
  report.forEach((entry: any) => {
    if (entry?.type !== 'inbound-rtp' || entry.kind !== 'audio') return;
    if (!inbound || (entry.packetsReceived ?? 0) > (inbound.packetsReceived ?? 0)) {
      inbound = entry;
    }
  });
  if (!inbound) return null;
  const num = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const totalSamplesReceived = num(inbound.totalSamplesReceived);
  const totalSamplesDuration = num(inbound.totalSamplesDuration);
  // Counters are in decoder output samples; derive the rate rather than assume it.
  const sampleRate = totalSamplesDuration > 0.5 && totalSamplesReceived > 0
    ? Math.round(totalSamplesReceived / totalSamplesDuration)
    : 48000;
  return {
    sampleRate,
    totalSamplesReceived,
    totalSamplesDuration,
    concealedSamples: num(inbound.concealedSamples),
    silentConcealedSamples: num(inbound.silentConcealedSamples),
    insertedSamplesForDeceleration: num(inbound.insertedSamplesForDeceleration),
    removedSamplesForAcceleration: num(inbound.removedSamplesForAcceleration),
    jitterBufferDelay: num(inbound.jitterBufferDelay),
    jitterBufferEmittedCount: num(inbound.jitterBufferEmittedCount),
    readAtMs,
  };
}

/** Parse the correlation fields carried on the bot participant. Exported for
 * a pure unit test; application code receives this through EstuaryClient's
 * audioPlaybackStarted event. */
export function readLiveKitPlaybackMetadata(
  changedAttributes: Record<string, string>,
  participantAttributes: Record<string, string> = {},
): AudioPlaybackMetadata {
  const read = (key: string): string | undefined =>
    changedAttributes[key] ?? participantAttributes[key];
  const messageId = read('estuary.message_id');
  const rawEpoch = read('estuary.tts_first_pcm_epoch_ms');
  const parsedEpoch = rawEpoch === undefined ? Number.NaN : Number(rawEpoch);
  return {
    transport: 'livekit',
    ...(messageId ? { messageId } : {}),
    ...(Number.isFinite(parsedEpoch) && parsedEpoch > 0
      ? { ttsFirstPcmEpochMs: parsedEpoch }
      : {}),
  };
}
