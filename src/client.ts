import { SocketManager } from './connection/socket-manager';
import { CredentialProvider } from './credentials';
import { createVoiceManager } from './voice/voice-manager';
import { RestClient } from './rest/rest-client';
import { MemoryClient } from './rest/memory-client';
import { CharacterClient } from './rest/character-client';
import { AudioPlayer } from './audio/audio-player';
import { TypedEventEmitter } from './utils/event-emitter';
import { Logger } from './utils/logger';
import { EstuaryError, ErrorCode } from './errors';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from './version';
import {
  EstuaryConfig,
  EstuaryEventMap,
  ConnectionState,
  SessionInfo,
  CharacterInfo,
  ShareOpenResponse,
  BotResponse,
  BotVoice,
  AudioPlaybackMetadata,
  BotAudioGap,
  BotAudioPlaybackStats,
  SttResponse,
  VoiceManager,
  ScriptLine,
  ScriptOptions,
  ScriptController,
} from './types';
import { StreamingActionParser } from './utils/action-parser';
import { ScriptPlayer, type ScriptHost } from './scripting/script-player';

const DEFAULT_SAMPLE_RATE = 24000;
const REST_UNAVAILABLE_MESSAGE =
  'REST API not available with session token auth. Use a server-side proxy for REST calls, '
  + 'or with tokenProvider, call connect() before using memory.';
// After this long hidden, a socket that still reports connected is treated as
// a zombie: past the server's Engine.IO ping window (~45s of silence) the
// server side is gone, but a page resumed from iOS suspension only finds out
// on its next overdue ping. Resume over a fresh connection instead.
const STALE_SOCKET_AFTER_HIDDEN_MS = 30_000;

export class EstuaryClient extends TypedEventEmitter<EstuaryEventMap> {
  private config: EstuaryConfig;
  private logger: Logger;
  private socketManager: SocketManager;
  private voiceManager: VoiceManager | null = null;
  private audioPlayer: AudioPlayer | null = null;
  private _memory: MemoryClient | null = null;
  private _character: CharacterClient | null = null;
  private _sessionInfo: SessionInfo | null = null;
  // Restricted client credentials (tokenProvider): the grant cache, and the
  // Bearer REST client whose memory client waits for connect().
  private credentials: CredentialProvider | null = null;
  private restClient: RestClient | null = null;
  private actionParsers = new Map<string, StreamingActionParser>();
  private _hasAutoInterrupted = false;
  private _autoInterruptGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private _isLiveKitSpeaking = false;
  private _liveKitPlaybackMessageId: string | null = null;
  private _activeScript: ScriptPlayer | null = null;
  // Warn once per client about bot audio that arrived over a transport we
  // cannot play, rather than once per chunk.
  private _warnedUnplayableAudio = false;
  // Voice was active when the socket unexpectedly dropped — restart it after
  // the next successful (re)connect.
  private _resumeVoiceOnReconnect = false;
  // Page-lifecycle state (browser only): voice was active when the page was
  // hidden (home button, tab switch, App Clip dismissal) and should resume
  // when the page becomes visible again.
  private _voiceActiveBeforeHide = false;
  private _hiddenAtMs = 0;
  private _resumingVoice = false;
  private _lifecycleBound = false;

  constructor(config: EstuaryConfig) {
    super();

    if (!config.apiKey && !config.sessionToken && !config.tokenProvider) {
      throw new EstuaryError(
        ErrorCode.AUTH_FAILED,
        'One of apiKey, sessionToken or tokenProvider must be provided',
      );
    }

    this.config = { ...config }; // Voice mode is fixed for this client's sessions.
    this.logger = new Logger(config.debug ?? false);
    this.credentials = config.tokenProvider ? new CredentialProvider(config.tokenProvider) : null;
    this.socketManager = new SocketManager(config, this.logger, this.credentials);
    this.forwardSocketEvents();
    this.bindPageLifecycle();

    // REST clients require an apiKey or a client grant. Session-token flows
    // (share links) must use a server-side proxy for any REST calls.
    if (this.credentials) {
      // Grants authenticate REST with Bearer and are bound to their canonical
      // player, which connect() learns: the memory client is created there.
      this.restClient = new RestClient(config.serverUrl, '', undefined, this.credentials);
      this._character = new CharacterClient(this.restClient);
    } else if (config.apiKey) {
      const restClient = new RestClient(config.serverUrl, config.apiKey);
      this._memory = new MemoryClient(restClient, config.characterId, config.playerId);
      this._character = new CharacterClient(restClient);
    }
  }

  /** Memory API client for querying memories, graphs, and facts */
  get memory(): MemoryClient {
    if (!this._memory) {
      throw new EstuaryError(ErrorCode.NOT_CONNECTED, REST_UNAVAILABLE_MESSAGE);
    }
    return this._memory;
  }

  /** Fetch character details including 3D model and avatar URLs. */
  async getCharacter(characterId?: string): Promise<CharacterInfo> {
    if (!this._character) {
      throw new EstuaryError(ErrorCode.NOT_CONNECTED, REST_UNAVAILABLE_MESSAGE);
    }
    return this._character.getCharacter(characterId ?? this.config.characterId);
  }

  /**
   * Open a permanent share link. Calls the backend's /open endpoint to mint a
   * fresh session token and resolve character metadata (including modelUrl).
   * Use the returned fields to construct an EstuaryClient with sessionToken auth.
   */
  static async openShare(
    serverUrl: string,
    shareId: string,
  ): Promise<ShareOpenResponse> {
    const url = `${serverUrl.replace(/\/+$/, '')}/api/v1/share/${shareId}/open`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE,
      },
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new EstuaryError(
        ErrorCode.REST_ERROR,
        `Share open failed (${res.status}): ${detail}`,
      );
    }
    return res.json() as Promise<ShareOpenResponse>;
  }

  /** Current session info (null if not connected) */
  get session(): SessionInfo | null {
    return this._sessionInfo;
  }

  /** Current connection state */
  get connectionState(): ConnectionState {
    return this.socketManager.state;
  }

  /** Whether the client is connected and authenticated */
  get isConnected(): boolean {
    return this.socketManager.isConnected;
  }

  /** Connect to the Estuary server and authenticate */
  async connect(): Promise<SessionInfo> {
    this.logger.info('Connecting...');
    const session = await this.socketManager.connect();
    this._sessionInfo = session;
    if (this.restClient && !this._memory) {
      this._memory = new MemoryClient(this.restClient, this.config.characterId, session.playerId);
    }
    return session;
  }

  /** Disconnect from the server */
  async disconnect(): Promise<void> {
    this.logger.info('Disconnecting...');
    this._resumeVoiceOnReconnect = false;
    this._voiceActiveBeforeHide = false;
    if (this._activeScript && this._activeScript.state !== 'done') {
      this._activeScript.stop();
    }
    this._activeScript = null;
    if (this._autoInterruptGraceTimer) {
      clearTimeout(this._autoInterruptGraceTimer);
      this._autoInterruptGraceTimer = null;
    }
    await this.stopVoice();
    this.audioPlayer?.dispose();
    this.audioPlayer = null;
    this.socketManager.disconnect();
    this._sessionInfo = null;
  }

  /** Send a text message to the character. Defaults to textOnly=true (no TTS audio response). Pass textOnly=false to receive voice audio. */
  sendText(text: string, textOnly = true): void {
    this.ensureConnected();
    this.socketManager.emitEvent('text', { text, textOnly });
  }

  /** Script the character to say a specific prewritten line. Defaults to TTS enabled (textOnly=false). */
  sayLine(text: string, textOnly = false): void {
    if (!text?.trim()) return;
    this.ensureConnected();
    this.socketManager.emitEvent('say_line', { text, text_only: textOnly });
  }

  /**
   * Script a sequence of prewritten lines. Lines are paced so each finishes before the next
   * is sent — required because say_line interrupts any in-progress response server-side, so
   * unpaced lines would stomp each other. Returns a controller (play/pause/resume/next/stop +
   * an awaitable `done`). Starting a new script stops any currently-active one.
   */
  playScript(lines: ScriptLine[], opts?: ScriptOptions): ScriptController {
    this.ensureConnected();
    if (this._activeScript && this._activeScript.state !== 'done') {
      this._activeScript.stop();
    }
    const player = new ScriptPlayer(this.createScriptHost(), lines, opts);
    this._activeScript = player;
    return player;
  }

  /** Convenience alias of playScript() for fire-and-forget scripted sequences. */
  sayLines(lines: ScriptLine[], opts?: ScriptOptions): ScriptController {
    return this.playScript(lines, opts);
  }

  private createScriptHost(): ScriptHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return {
      sayLine(text, textOnly) {
        self.sayLine(text, textOnly);
      },
      interrupt() {
        self.interrupt();
      },
      on(event, listener) {
        self.on(event, listener);
        return self;
      },
      off(event, listener) {
        self.off(event, listener);
        return self;
      },
      get isConnected() {
        return self.isConnected;
      },
      get willPlayScriptedAudio() {
        return self.audioPlayer != null;
      },
      emitScriptLineStarted(info) {
        self.emit('scriptLineStarted', info);
      },
      emitScriptComplete(info) {
        self.emit('scriptComplete', info);
      },
      log(msg) {
        self.logger.debug(msg);
      },
    };
  }

  /** Interrupt the current bot response */
  interrupt(messageId?: string): void {
    this.ensureConnected();
    this.socketManager.emitEvent('client_interrupt', { message_id: messageId });
    this.audioPlayer?.setInterruptedMessageId(messageId ?? this.audioPlayer.playingMessageId);
    this.audioPlayer?.clear();
    this._hasAutoInterrupted = true;
    if (this._autoInterruptGraceTimer) {
      clearTimeout(this._autoInterruptGraceTimer);
      this._autoInterruptGraceTimer = null;
    }
    if (this.config.suppressMicDuringPlayback) {
      this.voiceManager?.setSuppressed?.(false);
    }
  }

  /** Send a camera image for vision processing */
  sendCameraImage(imageBase64: string, mimeType: string, requestId?: string, text?: string): void {
    this.ensureConnected();
    this.socketManager.emitEvent('camera_image', {
      image: imageBase64,
      mime_type: mimeType,
      request_id: requestId,
      text,
    });
  }

  /** Update session preferences */
  updatePreferences(preferences: { enableVisionAcknowledgment?: boolean }): void {
    this.ensureConnected();
    this.socketManager.emitEvent('update_preferences', preferences);
  }

  /** Notify server that audio playback completed for a message */
  notifyAudioPlaybackComplete(messageId?: string): void {
    this.ensureConnected();
    this.socketManager.emitEvent('audio_playback_complete', { message_id: messageId });
  }

  /**
   * Send the client's rest-pose quats so SARAH can compute retargeting deltas.
   * REQUIRED for body animation. MUST be called once per session, AFTER `connect()`
   * resolves and BEFORE the first sendText / startVoice / sayLine. The server-side
   * worker waits up to 200 ms for this at SARAH session-open time; late arrivals
   * are logged-and-ignored. See SDK_CONTRACT.md bind_pose for the canonical bone
   * names and quaternion convention (xyzw, w >= 0).
   */
  sendBindPose(bones: Record<string, [number, number, number, number]>): void {
    this.ensureConnected();
    this.socketManager.emitEvent('bind_pose', { bones });
  }

  /**
   * Per-frame user floor-projected head position (paper p_y) for SARAH dyadic
   * conditioning. Coordinates are in meters in the agent's reference frame at
   * session start (agent at origin, looking down +z; +x is the agent's right).
   * Emit at ~30 Hz while voice is active. RPUSH'd onto sarah:user_stream:{session_id}
   * by the gateway and forwarded to SARAH PCM_USER + USER_POS by the worker.
   */
  sendUserPos(x: number, y: number): void {
    this.ensureConnected();
    this.socketManager.emitEvent('user_pos', { x, y });
  }

  // ─── Voice ───────────────────────────────────────────────────

  /** Start voice input (requests microphone permission) */
  async startVoice(): Promise<void> {
    this.ensureConnected();

    if (this.voiceManager?.isActive) {
      throw new EstuaryError(ErrorCode.VOICE_ALREADY_ACTIVE, 'Voice is already active');
    }

    const transport = this.config.voiceTransport ?? 'auto';
    const sampleRate = this.config.audioSampleRate ?? DEFAULT_SAMPLE_RATE;

    const result = await createVoiceManager(
      transport,
      this.socketManager,
      sampleRate,
      this.logger,
      this.config.voiceMode,
      this.config.audioProcessing,
    );
    if (!result) {
      throw new EstuaryError(ErrorCode.VOICE_NOT_SUPPORTED, 'No voice transport available');
    }
    this.voiceManager = result.manager;

    // Set up audio player for bot voice responses (WebSocket only).
    // In LiveKit mode, audio arrives via WebRTC — the AudioPlayer's AudioContext
    // and HTMLAudioElement would compete for mobile audio resources.
    if (!this.audioPlayer && result.resolvedTransport === 'websocket' && typeof AudioContext !== 'undefined') {
      this.audioPlayer = new AudioPlayer(sampleRate, (event) => {
        if (event.type === 'started') {
          this.startPlaybackGrace();
          this.emit('audioPlaybackStarted', event.messageId);
          if (this.config.suppressMicDuringPlayback) {
            this.voiceManager?.setSuppressed?.(true);
          }
        } else if (event.type === 'complete') {
          this.emit('audioPlaybackComplete', event.messageId);
          this.emit('botAudioLevel', 0);
          this.notifyAudioPlaybackComplete(event.messageId);
          if (this.config.suppressMicDuringPlayback) {
            this.voiceManager?.setSuppressed?.(false);
          }
        }
      });
    }

    const manager = this.voiceManager;
    try {
      await manager.start();
    } catch (err) {
      manager.dispose();
      if (this.voiceManager === manager) this.voiceManager = null;
      throw err;
    }
    if (this.voiceManager !== manager) {
      manager.dispose();
      throw new EstuaryError(ErrorCode.VOICE_NOT_ACTIVE, 'Voice session ended during setup');
    }

    // Wire LiveKit speaking state (participant attributes) to events
    this.voiceManager.setSpeakingStateCallback?.((
      speaking: boolean,
      metadata?: AudioPlaybackMetadata,
    ) => {
      const messageId =
        metadata?.messageId ?? this._liveKitPlaybackMessageId ?? 'livekit-audio';
      if (speaking) {
        const isNewPlayback =
          !this._isLiveKitSpeaking || messageId !== this._liveKitPlaybackMessageId;
        this._isLiveKitSpeaking = true;
        this._liveKitPlaybackMessageId = messageId;
        if (!isNewPlayback) return;
        this.startPlaybackGrace();
        this.emit('audioPlaybackStarted', messageId, metadata);
        if (this.config.suppressMicDuringPlayback) {
          this.voiceManager?.setSuppressed?.(true);
        }
      } else {
        this._isLiveKitSpeaking = false;
        this._liveKitPlaybackMessageId = null;
        this.emit('audioPlaybackComplete', messageId);
        this.emit('botAudioLevel', 0);
        this.notifyAudioPlaybackComplete(messageId);
        if (this.config.suppressMicDuringPlayback) {
          this.voiceManager?.setSuppressed?.(false);
        }
      }
    });
    // Wire LiveKit audio level to botAudioLevel event
    this.voiceManager.setAudioLevelCallback?.((level: number) => {
      this.emit('botAudioLevel', level);
    });
    // Server-inserted silence in a reply's LiveKit audio (contract 1.66)
    this.voiceManager.setAudioGapCallback?.((gap: BotAudioGap) => {
      this.emit('botAudioGap', gap);
    });

    this.emit('voiceStarted');
  }

  /** Stop voice input */
  async stopVoice(): Promise<void> {
    const manager = this.voiceManager;
    if (manager?.isActive) {
      await manager.stop();
      manager.dispose();
      if (this.voiceManager !== manager) return;
      this.voiceManager = null;
      this._isLiveKitSpeaking = false;
      this.emit('voiceStopped');
    }
  }

  /** Press talk. Await readiness before prompting the user to speak. */
  async beginPushToTalk(): Promise<void> {
    this.ensureConnected();
    if (this.config.voiceMode !== 'push_to_talk') {
      throw new EstuaryError(ErrorCode.VOICE_MODE_MISMATCH, 'Set voiceMode to push_to_talk before connecting');
    }
    if (!this.voiceManager?.isActive || !this.voiceManager.beginPushToTalk) {
      throw new EstuaryError(ErrorCode.VOICE_NOT_ACTIVE, 'Call startVoice() before pressing talk');
    }
    await this.voiceManager.beginPushToTalk();
  }

  /** Release talk and finalize this turn, keeping the voice session prepared. */
  async endPushToTalk(): Promise<void> {
    if (this.config.voiceMode !== 'push_to_talk') {
      throw new EstuaryError(ErrorCode.VOICE_MODE_MISMATCH, 'Set voiceMode to push_to_talk before connecting');
    }
    await this.voiceManager?.endPushToTalk?.();
  }

  /** Whether the talk button is held, including while waiting for readiness. */
  get isPushToTalkActive(): boolean {
    return this.voiceManager?.isPushToTalkActive ?? false;
  }

  /**
   * Tear down voice state without requiring an active manager — used when the
   * server ends the session out from under us. Unlike stopVoice(), this also
   * disposes a manager whose transport already died (LiveKit room deleted →
   * isActive is false but the local mic track was never released).
   */
  private async releaseVoice(): Promise<void> {
    const manager = this.voiceManager;
    this.voiceManager = null;
    this._isLiveKitSpeaking = false;
    this.audioPlayer?.clear();
    if (!manager) return;
    try {
      if (manager.isActive) await manager.stop();
    } catch {
      // Server already tore the session down — continue local cleanup.
    }
    manager.dispose();
    this.emit('voiceStopped');
  }

  // ─── Page Lifecycle (browser only) ───────────────────────────
  //
  // Without this, backgrounding the page (home button, tab switch, App Clip
  // dismissal) leaves the LiveKit room joined: the bot's WebRTC <audio>
  // element keeps playing — iOS keeps pages with active audio running in the
  // background, so the character audibly keeps talking — and the room bills
  // connection-minutes until the server reaper fires. Hide → release voice
  // (livekit_leave rides the still-open socket, so the server deletes the
  // room immediately); show → resume voice, over a fresh connection when the
  // suspended socket can no longer be trusted.

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.handlePageHidden();
    } else {
      this.handlePageVisible();
    }
  };
  private readonly onPageHide = (): void => this.handlePageHidden();
  private readonly onPageShow = (): void => this.handlePageVisible();

  private bindPageLifecycle(): void {
    if (this.config.manageBrowserLifecycle === false) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);
    this._lifecycleBound = true;
  }

  private unbindPageLifecycle(): void {
    if (!this._lifecycleBound) return;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    this._lifecycleBound = false;
  }

  private handlePageHidden(): void {
    if (!this.voiceManager?.isActive) return;
    this._voiceActiveBeforeHide = true;
    this._hiddenAtMs = Date.now();
    // releaseVoice's synchronous prefix emits livekit_leave and starts the
    // room disconnect — the parts that must land before iOS suspends the
    // page. The rest completes in microtasks if the page survives.
    void this.releaseVoice();
  }

  private handlePageVisible(): void {
    if (!this._voiceActiveBeforeHide || this._resumingVoice) return;
    this._voiceActiveBeforeHide = false;
    this._resumingVoice = true;
    void this.resumeVoiceAfterHide().finally(() => {
      this._resumingVoice = false;
    });
  }

  private async resumeVoiceAfterHide(): Promise<void> {
    try {
      const hiddenMs = Date.now() - this._hiddenAtMs;
      if (this.socketManager.isConnected && hiddenMs >= STALE_SOCKET_AFTER_HIDDEN_MS) {
        this.socketManager.disconnect();
      }
      if (!this.socketManager.isConnected) {
        await this.connect();
      }
      if (!this.voiceManager?.isActive) {
        await this.startVoice();
      }
    } catch {
      // First attempt likely rode a zombie socket that still reported
      // connected — retry once over a guaranteed-fresh connection.
      try {
        this.socketManager.disconnect();
        await this.connect();
        if (!this.voiceManager?.isActive) {
          await this.startVoice();
        }
      } catch (err) {
        this.emit('error', new EstuaryError(
          ErrorCode.CONNECTION_FAILED,
          'Failed to resume voice after returning to the page',
          err,
        ));
        return;
      }
    }
    // The page may have been hidden again mid-resume — don't leave a billed
    // call running in the background.
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden' &&
      this.voiceManager?.isActive
    ) {
      this.handlePageHidden();
    }
  }

  /**
   * Permanently dispose this client: disconnects and unbinds the browser
   * page-lifecycle listeners. Use when discarding the instance for good —
   * a disposed client no longer releases/resumes voice on page hide/show.
   */
  async dispose(): Promise<void> {
    this.unbindPageLifecycle();
    await this.disconnect();
  }

  /** Toggle microphone mute */
  toggleMute(): void {
    if (!this.voiceManager?.isActive) {
      throw new EstuaryError(ErrorCode.VOICE_NOT_ACTIVE, 'Voice is not active');
    }
    this.voiceManager.toggleMute();
  }

  /** Whether the microphone is muted */
  get isMuted(): boolean {
    return this.voiceManager?.isMuted ?? false;
  }

  /**
   * Audio-clock elapsed time (seconds) for a specific bot message.
   *
   * Returns the actual amount of audio the user has heard for `messageId`,
   * derived from `AudioContext.currentTime` and capped at cumulative
   * buffered duration. Pauses during inter-chunk silence gaps. Consumers
   * that must stay synchronized with audible playback (e.g. body-animation
   * playhead) should use this instead of wall clock.
   *
   * Returns 0 if `messageId` isn't the currently-active message or audio
   * hasn't started playing yet. WebSocket transport only.
   */
  getAudioPlaybackTime(messageId: string): number {
    return this.audioPlayer?.getAudioElapsedForMessage(messageId) ?? 0;
  }

  /**
   * MediaStream carrying decoded bot TTS playback (WebSocket transport only).
   *
   * Returns null until the first audio chunk arrives — the AudioContext and
   * MediaStreamDestination are created lazily on first enqueue. Consumers
   * should poll this getter (e.g. on `audioPlaybackStarted`) rather than
   * caching at session start.
   *
   * Intended for visualization / lipsync taps that need to inspect the audio
   * signal without owning the playback graph.
   */
  getPlaybackStream(): MediaStream | null {
    return this.audioPlayer?.playbackStream ?? null;
  }

  /**
   * WebRTC jitter-buffer counters for the bot's audio track (LiveKit transport
   * only; null otherwise or before the bot's track is subscribed).
   *
   * An `<audio>` element's `currentTime` counts every sample played out,
   * including those the jitter buffer conceals or inserts to stretch audio, so
   * an animation clock built on it drifts ahead of the speech (0.73 s over a
   * 42 s reply was measured locally). Subtract
   * `(concealedSamples + insertedSamplesForDeceleration -
   * removedSamplesForAcceleration) / sampleRate` accumulated since your anchor,
   * and hold through `botAudioGap` silences, to follow the speech itself.
   * Poll a few times a second; each call reads `RTCRtpReceiver.getStats()`.
   */
  async getBotAudioPlaybackStats(): Promise<BotAudioPlaybackStats | null> {
    return (await this.voiceManager?.getPlaybackStats?.()) ?? null;
  }

  /** Whether mic suppression during playback is enabled */
  get suppressMicDuringPlayback(): boolean {
    return this.config.suppressMicDuringPlayback ?? false;
  }

  /** Update mic suppression during playback at runtime (no reconnect needed) */
  set suppressMicDuringPlayback(enabled: boolean) {
    this.config.suppressMicDuringPlayback = enabled;
    if (!this.voiceManager?.isActive) return;
    if (enabled && this._isBotPlaying) {
      this.voiceManager.setSuppressed?.(true);
    } else if (!enabled) {
      this.voiceManager.setSuppressed?.(false);
    }
  }

  /** Whether voice is currently active */
  get isVoiceActive(): boolean {
    return this.voiceManager?.isActive ?? false;
  }

  // ─── Internal ────────────────────────────────────────────────

  private ensureConnected(): void {
    if (!this.socketManager.isConnected) {
      throw new EstuaryError(ErrorCode.NOT_CONNECTED, 'Not connected to server. Call connect() first.');
    }
  }

  /** Whether bot audio is currently playing (via AudioPlayer or LiveKit) */
  private get _isBotPlaying(): boolean {
    return (this.audioPlayer?.playing ?? false) || this._isLiveKitSpeaking;
  }

  /** Suppress auto-interrupt for 1500ms so trailing STT partials from the
   *  user's previous speech don't kill the new bot audio. */
  private startPlaybackGrace(): void {
    this._hasAutoInterrupted = true;
    if (this._autoInterruptGraceTimer) clearTimeout(this._autoInterruptGraceTimer);
    this._autoInterruptGraceTimer = setTimeout(() => {
      this._hasAutoInterrupted = false;
      this._autoInterruptGraceTimer = null;
    }, 1500);
  }

  private forwardSocketEvents(): void {
    // Forward all socket manager events to this client's event emitter
    this.socketManager.on('connected', (session) => {
      this._sessionInfo = session;
      const resumeVoice = this._resumeVoiceOnReconnect && !this._resumingVoice;
      this._resumeVoiceOnReconnect = false;
      this.emit('connected', session);
      if (resumeVoice && !this.voiceManager?.isActive) {
        void this.startVoice().catch((err) => {
          this.emit('error', new EstuaryError(
            ErrorCode.CONNECTION_FAILED,
            'Failed to resume voice after reconnect',
            err,
          ));
        });
      }
    });
    this.socketManager.on('disconnected', (reason) => {
      this._sessionInfo = null;
      this.actionParsers.clear();
      // A dropped transport orphans the voice session: the server-side
      // session (and its LiveKit room) died with the socket, but the local
      // manager stays isActive — mic hot, and the next startVoice() throws
      // VOICE_ALREADY_ACTIVE. Release it, and if the drop was unexpected,
      // arrange to restart voice after the next successful (re)connect.
      // (session_timeout/voice_timeout already nulled the manager
      // synchronously, so an idle reap never sets the resume flag here.)
      const voiceWasActive = this.voiceManager?.isActive ?? false;
      void this.releaseVoice();
      if (
        voiceWasActive &&
        reason !== 'manual' &&
        reason !== 'io server disconnect' &&
        (this.config.resumeVoiceOnReconnect ?? true)
      ) {
        this._resumeVoiceOnReconnect = true;
      }
      this.emit('disconnected', reason);
    });
    this.socketManager.on('reconnecting', (attempt) => this.emit('reconnecting', attempt));
    this.socketManager.on('connectionStateChanged', (state) => this.emit('connectionStateChanged', state));
    this.socketManager.on('botResponse', (response) => this.handleBotResponse(response));
    this.socketManager.on('guardrailEvent', (event) => this.emit('guardrailEvent', event));
    this.socketManager.on('botVoice', (voice) => this.handleBotVoice(voice));
    this.socketManager.on('botAnimation', (frame) => this.emit('botAnimation', frame));
    this.socketManager.on('botPose', (frame) => this.emit('botPose', frame));
    this.socketManager.on('sttResponse', (response) => {
      this.maybeAutoInterrupt(response);
      this.emit('sttResponse', response);
    });
    this.socketManager.on('interrupt', (data) => {
      this.audioPlayer?.setInterruptedMessageId(data.messageId ?? null);
      this.audioPlayer?.clear();
      this.actionParsers.clear();
      if (this.config.suppressMicDuringPlayback) {
        this.voiceManager?.setSuppressed?.(false);
      }
      this.emit('interrupt', data);
    });
    this.socketManager.on('error', (error) => this.emit('error', error));
    this.socketManager.on('authError', (error) => this.emit('authError', error));
    this.socketManager.on('quotaExceeded', (data) => this.emit('quotaExceeded', data));
    this.socketManager.on('sessionTimeout', (data) => {
      // The server ended the session (idle reap) and disconnects right after.
      // Release voice resources now: a stale WebSocket manager stays isActive
      // (mic hot, next startVoice throws VOICE_ALREADY_ACTIVE) and a dead
      // LiveKit manager is never disposed. Resume = connect() + startVoice().
      void this.releaseVoice();
      this.emit('sessionTimeout', data);
    });
    this.socketManager.on('voiceTimeout', (data) => {
      // The server released the call's voice resources after voice inactivity
      // (room already deleted server-side) while keeping the socket — text
      // chat continues. Release local voice state (mic off, transport
      // disposed; also emits voiceStopped). Apps can present this as an
      // auto-muted microphone and call startVoice() when the user unmutes.
      void this.releaseVoice();
      this.emit('voiceTimeout', data);
    });
    this.socketManager.on('cameraCaptureRequest', (request) => this.emit('cameraCaptureRequest', request));
    // Typed client_action events (contract v1.9) — same public characterAction
    // event as the legacy text-tag path, so integrators see no API change.
    this.socketManager.on('characterAction', (action) => this.emit('characterAction', action));
    this.socketManager.on('livekitConnected', (room) => this.emit('livekitConnected', room));
    this.socketManager.on('livekitDisconnected', () => this.emit('livekitDisconnected'));
    this.socketManager.on('memoryUpdated', (event) => this.emit('memoryUpdated', event));
  }

  private handleBotResponse(response: BotResponse): void {
    const { messageId } = response;

    // Legacy inline <action/> tag parsing (pre-contract-v1.9). Actions now
    // arrive as typed client_action events (see forwardSocketEvents); the
    // server no longer instructs models to emit tags, so this parser is
    // dormant — but models may still emit stray tags, and we keep stripping
    // them from the displayed text (and firing characterAction if one slips
    // through). Remove after the deprecation window.
    if (!this.actionParsers.has(messageId)) {
      this.actionParsers.set(messageId, new StreamingActionParser());
    }
    const parser = this.actionParsers.get(messageId)!;

    // Parse actions from accumulated text
    const { actions, cleanText } = parser.parse(response.text);

    // Emit characterAction events for newly discovered actions
    for (const action of actions) {
      this.emit('characterAction', {
        name: action.name,
        params: action.params,
        messageId,
      });
    }

    // Forward botResponse with cleaned text
    this.emit('botResponse', {
      ...response,
      text: cleanText,
    });

    // Clean up parser when message is final
    if (response.isFinal) {
      this.actionParsers.delete(messageId);
    }
  }

  private handleBotVoice(voice: BotVoice): void {
    this.emit('botVoice', voice);
    if (voice.audio) {
      // WebSocket transport — real audio data, AudioPlayer handles full lifecycle
      if (this.audioPlayer) {
        this.audioPlayer.enqueue(voice);
      } else if (!this._warnedUnplayableAudio) {
        // The server only sends audio-bearing bot_voice over Socket.IO when its
        // LiveKit send failed and it fell back. In LiveKit mode there is no
        // AudioPlayer (an AudioContext would compete with the WebRTC track for
        // mobile audio resources), so that fallback is silently inaudible —
        // which reads as the character skipping part of a line. Say so once.
        this._warnedUnplayableAudio = true;
        this.logger.warn(
          'Received bot_voice audio with no AudioPlayer (LiveKit transport) — ' +
            'the server fell back to Socket.IO audio delivery and this audio ' +
            'cannot be played. Check the gateway for "LiveKit audio send failed".',
        );
      }
      // Compute and emit audio level from PCM data
      this.emit('botAudioLevel', this.computeAudioLevel(voice.audio));
    }
    // LiveKit transport: metadata-only bot_voice events are ignored.
    // Speaking lifecycle is driven by participant attributes via
    // setSpeakingStateCallback in startVoice().
  }

  /** Compute RMS audio level (0-1) from base64-encoded Int16 PCM. */
  private computeAudioLevel(base64Audio: string): number {
    try {
      const binaryStr = atob(base64Audio);
      const len = binaryStr.length;
      // Sample every 8th sample for performance (voice chunks are small)
      const step = 16; // 8 samples * 2 bytes per Int16
      let sum = 0;
      let count = 0;
      for (let i = 0; i + 1 < len; i += step) {
        const sample = (binaryStr.charCodeAt(i) | (binaryStr.charCodeAt(i + 1) << 8));
        const signed = sample > 32767 ? sample - 65536 : sample;
        const normalized = signed / 32768;
        sum += normalized * normalized;
        count++;
      }
      if (count === 0) return 0;
      // RMS is typically 0-0.3 for speech; scale up to 0-1 range
      return Math.min(1, Math.sqrt(sum / count) * 5);
    } catch {
      return 0;
    }
  }

  private maybeAutoInterrupt(stt: SttResponse): void {
    if ((this.config.autoInterruptOnSpeech ?? true) === false) return;
    if (this.config.suppressMicDuringPlayback) return;
    if (stt.isFinal) return;
    if (!this._isBotPlaying) return;
    if (this._hasAutoInterrupted) return;

    this._hasAutoInterrupted = true;
    this.interrupt();
  }
}
