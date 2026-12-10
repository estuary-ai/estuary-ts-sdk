import type { TokenProvider } from './credentials';

// ─── Configuration ───────────────────────────────────────────────

/**
 * Browser microphone DSP applied at capture (getUserMedia constraints on the
 * WebSocket path; LiveKit `audioCaptureDefaults` on the LiveKit path).
 *
 * Defaults (all enabled) follow WebRTC/LiveKit best practice and are correct for
 * human-facing voice and speech-to-text. HOWEVER, pipelines that feed the raw
 * audio to a model trained on unprocessed audio — notably SARAH body animation,
 * whose HuBERT features are sensitive to auto-gain pumping, noise-suppression
 * "musical noise", and voice-isolation artifacts on quiet input — should DISABLE
 * `autoGainControl`, `noiseSuppression`, and `voiceIsolation` while KEEPING
 * `echoCancellation` (still needed when the user is on speakers). Each field
 * defaults to `true` when omitted, so existing consumers are unaffected.
 */
export interface AudioProcessingOptions {
  /** Cancel bot/system audio that leaks into the mic (keep ON when on speakers). Default: true. */
  echoCancellation?: boolean;
  /** Attenuate steady background noise. Aggressive on quiet input → distortion. Default: true. */
  noiseSuppression?: boolean;
  /** Auto-adjust mic gain. On a silent room this cranks ~30 dB and pumps → OOD. Default: true. */
  autoGainControl?: boolean;
  /** Neural voice isolation (LiveKit path only; ignored on WebSocket). Default: true. */
  voiceIsolation?: boolean;
}

export interface EstuaryConfig {
  /** Base URL of the Estuary server (e.g., "https://api.estuary-ai.com") */
  serverUrl: string;
  /** API key (starts with "est_"). Required unless sessionToken or tokenProvider is provided. */
  apiKey?: string;
  /** Session token from share exchange (starts with "sst_"). Alternative to apiKey for share flows. */
  sessionToken?: string;
  /**
   * Restricted client credentials (SDK_CONTRACT v1.31): fetches a short-lived
   * `ect_` grant from your own backend, which calls `POST /api/v1/client-tokens`
   * with its server-only API key. The alternative to apiKey on end-user devices,
   * which must never hold a developer key. The SDK renews the grant on the live
   * socket before it expires, and reconnects with a fresh one.
   */
  tokenProvider?: TokenProvider;
  /** Character (agent) ID */
  characterId: string;
  /**
   * Unique identifier for the end user. With tokenProvider the grant's own
   * playerId is used instead, since the grant is bound to it.
   */
  playerId: string;
  /** Audio sample rate in Hz (default: 16000) */
  audioSampleRate?: number;
  /** Opt in to A2F bot_animation events (requires global ENABLE_A2F=true on the backend; also requires audioSampleRate=16000 for the worker A2F gate to fire). Default: false */
  enableAnimation?: boolean;
  /** Opt in to GestureSync bot_pose events for full-body cospeech animation (126-joint MHR LOCAL quat frames, rig `mhr126`; the skeleton arrives once in `SessionInfo.animationCapabilities.body.descriptor`). Requires the active character to have body animation provisioned AND audioSampleRate=16000 (HuBERT 16 kHz gate). Default: false. See SDK_CONTRACT.md §body_animation_stream. */
  enableBodyAnimation?: boolean;
  /** Auto-reconnect on disconnect (default: true) */
  autoReconnect?: boolean;
  /** Max reconnect attempts (default: 5) */
  maxReconnectAttempts?: number;
  /** Base delay between reconnect attempts in ms (default: 2000). Actual delay is baseDelay × attemptNumber (linear backoff). */
  reconnectDelayMs?: number;
  /** Enable debug logging (default: false) */
  debug?: boolean;
  /** Voice transport: 'websocket' | 'livekit' | 'auto' (default: 'auto') */
  voiceTransport?: VoiceTransport;
  /** 'continuous' (default) or explicit press/release with beginPushToTalk()/endPushToTalk().
   *  Choose before connecting; the server keeps PTT enabled until reconnect. */
  voiceMode?: VoiceMode;
  /** Enable real-time memory extraction after each response (default: false) */
  realtimeMemory?: boolean;
  /** Suppress mic during TTS playback (software AEC fallback, disables barge-in). Default: false */
  suppressMicDuringPlayback?: boolean;
  /** Proactively interrupt bot audio when user starts speaking (default: true) */
  autoInterruptOnSpeech?: boolean;
  /** Override browser mic DSP (AGC / noise suppression / echo cancellation /
   *  voice isolation). Omit for the standard voice/STT-optimized defaults (all
   *  enabled). Disable AGC + noiseSuppression + voiceIsolation for raw-audio
   *  pipelines like SARAH body animation. See {@link AudioProcessingOptions}. */
  audioProcessing?: AudioProcessingOptions;
  /** Manage the browser page lifecycle (default: true; no-op outside browsers).
   *  When the page is hidden or dismissed (home button, tab switch, App Clip
   *  close), voice is released — the LiveKit room is left server-side so audio
   *  and billing stop — and when the page becomes visible again, voice resumes
   *  automatically (reconnecting the socket first if the suspended one went
   *  stale). Set false to manage backgrounding yourself. */
  manageBrowserLifecycle?: boolean;
  /** Restart voice automatically after an unexpected disconnect once the
   *  connection is re-established, if voice was active when it dropped
   *  (default: true). Server-initiated disconnects (idle reap, quota) never
   *  auto-resume regardless of this flag. */
  resumeVoiceOnReconnect?: boolean;
  /** Per-session client capability declaration. Tells the server what the device
   *  can physically do (camera, microphone, speaker). When omitted, the server
   *  defaults all fields to true for backward compatibility. Tools requiring a
   *  capability are hidden from the LLM when that capability is false (e.g.
   *  `request_camera_image` is suppressed when `camera: false`). */
  capabilities?: SessionCapabilities;
}

export type VoiceTransport = 'websocket' | 'livekit' | 'auto';
export type VoiceMode = 'continuous' | 'push_to_talk';

/** Per-session *device* capability declaration. Pass on `EstuaryConfig.capabilities`.
 *
 *  Protocol capabilities are not part of this interface. The SDK adds
 *  `client_action: true` to the wire payload itself (see socket-manager), since
 *  whether this build understands typed `client_action` events is a fact about
 *  the SDK, not a choice the app gets to make. */
export interface SessionCapabilities {
  /** Schema version. Defaults to "1" when omitted. */
  version?: string;
  /** Device has a camera the SDK can call `sendCameraImage()` against. */
  camera?: boolean;
  /** Device has a microphone usable for voice capture. */
  microphone?: boolean;
  /** Device has a speaker usable for TTS playback. */
  speaker?: boolean;
}

// ─── Connection State ────────────────────────────────────────────

export enum ConnectionState {
  Disconnected = 'disconnected',
  Connecting = 'connecting',
  Connected = 'connected',
  Reconnecting = 'reconnecting',
  Error = 'error',
}

// ─── Wire Format Types (snake_case from server) ─────────────────

/** @internal */
export interface WireMhrRigDescriptor {
  joint_names: string[];
  parents: number[];
  rest_local_translations_m: [number, number, number][];
  rest_local_quats_xyzw: [number, number, number, number][];
}

/** @internal */
export interface WireAnimationCapabilities {
  face?: { active: boolean; provider: string };
  body?: {
    active: boolean;
    provider: string;
    rig: string;
    rig_version?: string;
    descriptor?: WireMhrRigDescriptor;
  };
}

/** @internal */
export interface WireSessionInfo {
  session_id: string;
  conversation_id: string;
  character_id: string;
  player_id: string;
  animation_capabilities?: WireAnimationCapabilities;
}

/** @internal */
export interface WireBotResponse {
  text: string;
  is_final: boolean;
  partial: string;
  message_id: string;
  chunk_index: number;
  is_interjection: boolean;
  token_stream?: boolean;
}

/** @internal */
export interface WireBotVoice {
  audio?: string;
  message_id: string;
  chunk_index: number;
  sample_rate?: number;
  is_final?: boolean;
  is_livekit?: boolean;
}

// Wire envelope from worker._publish_bot_animation (worker.py:232-247). The Socket.IO payload is the `data` sub-object.
/** @internal */
export interface WireBotAnimation {
  message_id: string;
  sequence: number;
  time_code_sec: number;
  fps: number;
  weights: Record<string, number>;
  emit_epoch_ms: number;
  is_final: boolean;
}

// Wire envelope for bot_pose (SDK_CONTRACT.md §body_animation_stream, 1.65).
// Emitted by the gateway response_router after worker -> GestureSync Triton.
/** @internal */
export interface WireBotPose {
  message_id: string;
  sequence: number; // 0-based; -1 on terminator
  time_code_sec: number;
  fps: number; // always 30
  quats: number[]; // 126 joints x xyzw LOCAL, descriptor order (504 numbers); [] on terminator
  hips_world: [number, number, number]; // root delta, MHR canonical frame, meters
  emit_epoch_ms: number;
  is_final: boolean; // true only on terminator (sequence === -1)
}

/** @internal */
export interface WireSttResponse {
  text: string;
  is_final: boolean;
}

/** @internal */
export interface WireInterruptData {
  message_id?: string;
  reason?: string;
  interrupted_at?: string;
}

/** @internal */
export interface WireQuotaExceededData {
  message: string;
  current: number;
  limit: number;
  remaining: number;
  tier: string;
}

/** @internal */
export interface WireSessionTimeoutData {
  reason: string;
  idle_seconds: number;
  timeout_seconds: number;
}

/** @internal */
export interface WireVoiceTimeoutData {
  reason: string;
  idle_seconds: number;
  timeout_seconds: number;
}

/** @internal */
export interface WireLiveKitTokenResponse {
  token: string;
  url: string;
  room: string;
}

/** @internal */
export interface WireCameraCaptureRequest {
  request_id: string;
  text?: string;
}

/** @internal — new_memories items are already camelCase from Memory.to_dict() */
export interface WireMemoryUpdated {
  agent_id: string;
  player_id: string;
  memories_extracted: number;
  facts_extracted: number;
  conversation_id: string;
  new_memories: MemoryData[];
  timestamp: string;
}

/** @internal — typed client_action event (SDK_CONTRACT.md v1.9, SCRUM-202) */
export interface WireClientAction {
  name: string;
  /** Validated server-side against the character's declared parameter types. */
  arguments: Record<string, string | number | boolean>;
  message_id: string;
  /** Sentence counter when the action was emitted; not needed for correct behavior. */
  chunk_index: number;
  /** ISO 8601 server emit time. */
  timestamp: string;
}

// ─── Public Types (camelCase) ────────────────────────────────────

/** The bot_pose skeleton, sent once per session (SDK_CONTRACT.md `MhrRigDescriptor`). Wire order everywhere. */
export interface MhrRigDescriptor {
  /** 126 MHR joint names ("root", "l_upleg", …, "c_head_null"). */
  jointNames: string[];
  /** Kinematic parent index per joint; -1 for the root; parent < child. */
  parents: number[];
  /** Rest offset from the parent in the parent's rest frame, meters (root = [0,0,0]). */
  restLocalTranslationsM: [number, number, number][];
  /** Rest LOCAL rotation, xyzw; FK of these gives the MHR A-pose rest (root local == global). */
  restLocalQuatsXyzw: [number, number, number, number][];
}

export interface AnimationCapabilities {
  face?: { active: boolean; provider: string };
  body?: {
    active: boolean;
    provider: string;
    /** Skeleton id of the bot_pose wire. Hard-gate the body receiver on `"mhr126"`. */
    rig: string;
    rigVersion?: string;
    /** Present when `active` is true. */
    descriptor?: MhrRigDescriptor;
  };
}

export interface SessionInfo {
  sessionId: string;
  conversationId: string;
  characterId: string;
  playerId: string;
  /** Per-session animation capabilities (SDK_CONTRACT.md §session_info). */
  animationCapabilities?: AnimationCapabilities;
}

export interface GuardrailEvent {
  eventId: string;
  messageId: string;
  characterId: string;
  action: 'regenerating' | 'fallback' | 'acknowledgment_blocked';
  attempt: number;
  categories: string[];
}

export interface WireGuardrailEvent {
  event_id: string;
  message_id: string;
  character_id: string;
  action: GuardrailEvent['action'];
  attempt: number;
  categories: string[];
}

export interface BotResponse {
  text: string;
  isFinal: boolean;
  partial: string;
  messageId: string;
  chunkIndex: number;
  isInterjection: boolean;
  tokenStream?: boolean;
}

export interface BotVoice {
  audio?: string;
  messageId: string;
  chunkIndex: number;
  /** Sample rate (Hz) of the PCM in `audio`, from the worker's TTS output
   * (e.g. 24000). Must be used to PLAY the audio — distinct from the SDK's
   * configured `audioSampleRate` (the MIC-uplink rate). */
  sampleRate?: number;
  isFinal?: boolean;
  isLivekit?: boolean;
}

/** Correlation metadata attached to audio playback lifecycle events.
 * Diagnostic only: consumers must not use these marks to schedule playback. */
export interface AudioPlaybackMetadata {
  transport: 'websocket' | 'livekit';
  /** Real worker/gateway utterance id when the transport can provide it. */
  messageId?: string;
  /** Worker wall-clock mark for the first published TTS PCM chunk. */
  ttsFirstPcmEpochMs?: number;
}

/**
 * Silence the server inserted into a reply's LiveKit audio because TTS
 * delivery stalled (SDK_CONTRACT 1.66, `estuary.audio_gap`). `atMs` is on the
 * reply's own audio timeline, which `botPose` frame indices (`frame / 30` s) and
 * `botAnimation.timeCodeSec` share; neither stream contains the silence, so an
 * animation clock driven by audio playback should hold at `atMs` for
 * `silenceMs` (indefinitely while `final` is false). LiveKit transport only.
 */
export interface BotAudioGap {
  messageId: string;
  /** Reply audio time (ms) at which the silence starts. */
  atMs: number;
  /** Silence inserted so far (ms); 0 on the opening event. */
  silenceMs: number;
  /** False when the gap opens, true once speech resumes with the total length. */
  final: boolean;
}

/**
 * Cumulative WebRTC jitter-buffer counters for the bot's audio track
 * (`inbound-rtp` stats; samples at `sampleRate`). A media element's
 * `currentTime` advances with every sample played out, including the ones the
 * jitter buffer conceals or inserts to stretch audio, so it runs ahead of the
 * speech by `(concealedSamples + insertedSamplesForDeceleration -
 * removedSamplesForAcceleration) / sampleRate` seconds. Fields a browser does
 * not report are 0. LiveKit transport only.
 */
export interface BotAudioPlaybackStats {
  /** Audio samples per second the counters are expressed in (usually 48000). */
  sampleRate: number;
  totalSamplesReceived: number;
  /** Seconds of audio played out, concealment and stretching included. */
  totalSamplesDuration: number;
  concealedSamples: number;
  silentConcealedSamples: number;
  insertedSamplesForDeceleration: number;
  removedSamplesForAcceleration: number;
  jitterBufferDelay: number;
  jitterBufferEmittedCount: number;
  /** performance.now() when the stats were read. */
  readAtMs: number;
}

export interface BotAnimation {
  messageId: string;
  sequence: number;
  timeCodeSec: number;
  fps: number;
  weights: Record<string, number>;
  emitEpochMs: number;
  isFinal: boolean;
}

/** The bot_pose wire rig this SDK understands (SDK_CONTRACT 1.65). */
export const BODY_RIG_ID = 'mhr126';

/**
 * GestureSync cospeech body-motion frame (SDK_CONTRACT.md body_animation_stream, rig `mhr126`).
 *
 * `quats` is flat: joint `j`'s LOCAL rotation is `quats[4j .. 4j+3]` (xyzw), in the
 * order of `SessionInfo.animationCapabilities.body.descriptor`, relative to that
 * joint's descriptor parent. Identity is NOT the rest pose (MHR A-pose locals).
 * A linked quat may arrive with w < 0 (cross-chunk sign continuity) — keep its sign.
 *
 * Terminator chunk: sequence === -1, quats === [], isFinal === true. Do NOT render.
 */
export interface BotPose {
  messageId: string;
  sequence: number;
  timeCodeSec: number;
  fps: number;
  quats: number[];
  /** Root position delta in meters, MHR canonical frame (+Y up, +Z forward, +X agent's left). */
  hipsWorld: [number, number, number];
  emitEpochMs: number;
  isFinal: boolean;
}

export interface SttResponse {
  text: string;
  isFinal: boolean;
}

export interface InterruptData {
  messageId?: string;
  reason?: string;
  interruptedAt?: string;
}

export interface QuotaExceededData {
  message: string;
  current: number;
  limit: number;
  remaining: number;
  tier: string;
}

/**
 * Emitted when the server ends the session due to inactivity (no conversation
 * activity for the server's idle timeout). The server disconnects the socket
 * right after; the SDK does not auto-reconnect from this — call connect()
 * again on explicit user intent to resume.
 */
export interface SessionTimeoutData {
  reason: string;
  idleSeconds: number;
  timeoutSeconds: number;
}

/**
 * Emitted when the server releases the CALL's voice resources after voice
 * inactivity (no user speech for the server's voice-idle timeout) while the
 * session itself stays connected — e.g. the user kept texting with a silent
 * call open. The LiveKit room is already deleted server-side; the SDK has
 * released the microphone and disposed the voice transport (voiceStopped is
 * also emitted). The socket remains connected and text chat continues.
 *
 * Recommended UX: present this as an auto-muted microphone rather than a
 * dropped call — keep the call UI open, show the mic as muted, and call
 * startVoice() again when the user unmutes.
 */
export interface VoiceTimeoutData {
  reason: string;
  idleSeconds: number;
  timeoutSeconds: number;
}

export interface LiveKitTokenResponse {
  token: string;
  url: string;
  room: string;
}

export interface CameraCaptureRequest {
  requestId: string;
  text?: string;
}

export interface MemoryData {
  id: string;
  userId: string;
  agentId: string;
  playerId: string;
  content: string;
  memoryType: string;
  confidence: number;
  status: string;
  sourceConversationId: string;
  sourceQuote?: string;
  source?: string;
  topic?: string;
  secondaryTopics?: string[];
  lastAccessedAt?: string | null;
  accessCount?: number;
  extractedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface MemoryUpdatedEvent {
  agentId: string;
  playerId: string;
  memoriesExtracted: number;
  factsExtracted: number;
  conversationId: string;
  newMemories: MemoryData[];
  timestamp: string;
}

// ─── Wire → Public Converters ────────────────────────────────────

/** @internal */
export function toSessionInfo(wire: WireSessionInfo): SessionInfo {
  const info: SessionInfo = {
    sessionId: wire.session_id,
    conversationId: wire.conversation_id,
    characterId: wire.character_id,
    playerId: wire.player_id,
  };
  const caps = wire.animation_capabilities;
  if (caps) {
    info.animationCapabilities = {};
    if (caps.face) info.animationCapabilities.face = { active: caps.face.active, provider: caps.face.provider };
    if (caps.body) {
      const d = caps.body.descriptor;
      info.animationCapabilities.body = {
        active: caps.body.active,
        provider: caps.body.provider,
        rig: caps.body.rig,
        rigVersion: caps.body.rig_version,
        descriptor: d
          ? {
              jointNames: d.joint_names,
              parents: d.parents,
              restLocalTranslationsM: d.rest_local_translations_m,
              restLocalQuatsXyzw: d.rest_local_quats_xyzw,
            }
          : undefined,
      };
    }
  }
  return info;
}

/** @internal */
export function toBotResponse(wire: WireBotResponse): BotResponse {
  return {
    text: wire.text,
    isFinal: wire.is_final,
    partial: wire.partial,
    messageId: wire.message_id,
    chunkIndex: wire.chunk_index,
    isInterjection: wire.is_interjection,
    tokenStream: wire.token_stream,
  };
}

/** @internal */
export function toBotVoice(wire: WireBotVoice): BotVoice {
  return {
    audio: wire.audio,
    messageId: wire.message_id,
    chunkIndex: wire.chunk_index,
    sampleRate: wire.sample_rate,
    isFinal: wire.is_final ?? false,
    isLivekit: wire.is_livekit,
  };
}

/** @internal */
export function toBotAnimation(wire: WireBotAnimation): BotAnimation {
  return {
    messageId: wire.message_id,
    sequence: wire.sequence,
    timeCodeSec: wire.time_code_sec,
    fps: wire.fps,
    // Normalize blendshape key casing: the NVIDIA A2F NIM emits blendshape
    // names in PascalCase (e.g., `JawOpen`, `EyeBlinkLeft`), but the ARKit-52
    // canonical naming and CC5 GLB morph targets use camelCase (`jawOpen`,
    // `eyeBlinkLeft`). Lower-casing the first character is a safe, lossless
    // transform for ARKit-like names (ASCII-first-letter, no leading digits).
    // Keys that are already camelCase are unchanged. This keeps consumers
    // naming-convention-agnostic.
    weights: normalizeBlendshapeKeys(wire.weights),
    emitEpochMs: wire.emit_epoch_ms,
    isFinal: wire.is_final,
  };
}

/** @internal */
export function toBotPose(wire: WireBotPose): BotPose {
  return {
    messageId: wire.message_id,
    sequence: wire.sequence,
    timeCodeSec: wire.time_code_sec,
    fps: wire.fps,
    quats: wire.quats,
    hipsWorld: wire.hips_world,
    emitEpochMs: wire.emit_epoch_ms,
    isFinal: wire.is_final,
  };
}

/**
 * Lowercase the first character of each key in a weights map.
 * `JawOpen` → `jawOpen`; `jawOpen` → `jawOpen` (no-op);
 * `` → `` (empty keys pass through).
 */
function normalizeBlendshapeKeys(
  weights: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k in weights) {
    if (k.length === 0) {
      out[k] = weights[k];
      continue;
    }
    const first = k.charCodeAt(0);
    // Only transform ASCII uppercase A-Z (65-90). Leaves already-camelCase keys
    // and non-ASCII-prefixed keys untouched.
    if (first >= 65 && first <= 90) {
      out[k[0].toLowerCase() + k.slice(1)] = weights[k];
    } else {
      out[k] = weights[k];
    }
  }
  return out;
}

/** @internal */
export function toSttResponse(wire: WireSttResponse): SttResponse {
  return {
    text: wire.text,
    isFinal: wire.is_final,
  };
}

/** @internal */
export function toInterruptData(wire: WireInterruptData): InterruptData {
  return {
    messageId: wire.message_id,
    reason: wire.reason,
    interruptedAt: wire.interrupted_at,
  };
}

/** @internal */
export function toQuotaExceededData(wire: WireQuotaExceededData): QuotaExceededData {
  return {
    message: wire.message,
    current: wire.current,
    limit: wire.limit,
    remaining: wire.remaining,
    tier: wire.tier,
  };
}

/** @internal */
export function toSessionTimeoutData(wire: WireSessionTimeoutData): SessionTimeoutData {
  return {
    reason: wire.reason,
    idleSeconds: wire.idle_seconds,
    timeoutSeconds: wire.timeout_seconds,
  };
}

/** @internal */
export function toVoiceTimeoutData(wire: WireVoiceTimeoutData): VoiceTimeoutData {
  return {
    reason: wire.reason,
    idleSeconds: wire.idle_seconds,
    timeoutSeconds: wire.timeout_seconds,
  };
}

/** @internal */
export function toLiveKitTokenResponse(wire: WireLiveKitTokenResponse): LiveKitTokenResponse {
  return {
    token: wire.token,
    url: wire.url,
    room: wire.room,
  };
}

/** @internal */
export function toCameraCaptureRequest(wire: WireCameraCaptureRequest): CameraCaptureRequest {
  return {
    requestId: wire.request_id,
    text: wire.text,
  };
}

/** @internal — argument values are stringified so `params` stays
 *  Record<string, string>, matching the legacy XML-attribute behavior
 *  (no type change for characterAction consumers). */
export function toCharacterAction(wire: WireClientAction): CharacterAction {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(wire.arguments ?? {})) {
    params[key] = String(value); // numbers via String(), booleans → "true"/"false"
  }
  return {
    name: wire.name,
    params,
    messageId: wire.message_id,
  };
}

/** @internal */
export function toMemoryUpdatedEvent(wire: WireMemoryUpdated): MemoryUpdatedEvent {
  return {
    agentId: wire.agent_id,
    playerId: wire.player_id,
    memoriesExtracted: wire.memories_extracted,
    factsExtracted: wire.facts_extracted,
    conversationId: wire.conversation_id,
    newMemories: wire.new_memories ?? [],
    timestamp: wire.timestamp,
  };
}

// ─── Character Info ──────────────────────────────────────────────

export interface CharacterInfo {
  id: string;
  name: string;
  tagline: string | null;
  avatar: string | null;
  modelUrl: string | null;
  modelPreviewUrl: string | null;
  modelStatus: string | null;
  sourceImageUrl: string | null;
}

// ─── Share Types ────────────────────────────────────────────────

export interface ShareOpenResponse {
  sessionToken: string;
  characterId: string;
  playerId: string;
  serverUrl: string;
  character: CharacterInfo & { personality?: string | null };
}

// ─── Character Actions ───────────────────────────────────────────

/**
 * A character-defined in-world action, emitted as a `characterAction` event.
 * Delivered by the server as a typed `client_action` event (contract v1.9);
 * the legacy inline `<action/>` text-tag parser also produces these while it
 * remains during the deprecation window.
 */
export interface CharacterAction {
  /** Action name (e.g., "follow_user", "sit", "look_at") */
  name: string;
  /** Action parameters as key-value pairs (values always strings) */
  params: Record<string, string>;
  /** Message ID of the bot response turn that contained this action */
  messageId: string;
}

// ─── Scripted Lines ──────────────────────────────────────────────

/** A scripted line: plain text (uses the script's default textOnly) or an explicit override. */
export type ScriptLine = string | { text: string; textOnly?: boolean };

export interface ScriptOptions {
  /** Default for plain-string lines: false = TTS audio (default), true = text-only. */
  textOnly?: boolean;
  /** Pause inserted after each line completes, in ms (default 0). */
  lineGapMs?: number;
  /** Begin speaking immediately on creation (default true). If false, call play(). */
  autoStart?: boolean;
  /** Repeat from the first line after the last (default false). */
  loop?: boolean;
  /** Force-advance a line if no completion signal arrives within this many ms (default 30000). */
  lineTimeoutMs?: number;
}

export type ScriptEndReason = 'finished' | 'stopped' | 'disconnected' | 'interrupted';
export type ScriptState = 'idle' | 'playing' | 'paused' | 'done';

export interface ScriptLineStartedInfo {
  index: number;
  text: string;
  messageId: string;
}

/** Handle returned by EstuaryClient.playScript() / sayLines(). */
export interface ScriptController {
  readonly length: number;
  /** Index of the current / most-recently-started line (-1 before the first line starts). */
  readonly index: number;
  readonly state: ScriptState;
  /** Resolves (never rejects) when the script ends, with the reason. Awaitable. */
  readonly done: Promise<{ reason: ScriptEndReason }>;
  play(): void;
  pause(): void;
  resume(): void;
  next(): void;
  stop(): void;
}

// ─── Event Map ───────────────────────────────────────────────────

export type EstuaryEventMap = {
  connected: (session: SessionInfo) => void;
  disconnected: (reason: string) => void;
  reconnecting: (attempt: number) => void;
  connectionStateChanged: (state: ConnectionState) => void;
  botResponse: (response: BotResponse) => void;
  guardrailEvent: (event: GuardrailEvent) => void;
  botVoice: (voice: BotVoice) => void;
  botAnimation: (frame: BotAnimation) => void;
  /** GestureSync cospeech body-motion frame (126-joint `mhr126`). Requires enableBodyAnimation: true and a body-provisioned character. */
  botPose: (frame: BotPose) => void;
  sttResponse: (response: SttResponse) => void;
  interrupt: (data: InterruptData) => void;
  error: (error: Error) => void;
  authError: (error: string) => void;
  quotaExceeded: (data: QuotaExceededData) => void;
  sessionTimeout: (data: SessionTimeoutData) => void;
  voiceTimeout: (data: VoiceTimeoutData) => void;
  cameraCaptureRequest: (request: CameraCaptureRequest) => void;
  characterAction: (action: CharacterAction) => void;
  voiceStarted: () => void;
  voiceStopped: () => void;
  livekitConnected: (room: string) => void;
  livekitDisconnected: () => void;
  audioPlaybackStarted: (messageId: string, metadata?: AudioPlaybackMetadata) => void;
  audioPlaybackComplete: (messageId: string) => void;
  /** Bot audio level 0.0–1.0, emitted during playback for both transports. */
  botAudioLevel: (level: number) => void;
  /** Silence the server inserted into a reply's audio (LiveKit only, contract 1.66). */
  botAudioGap: (gap: BotAudioGap) => void;
  memoryUpdated: (event: MemoryUpdatedEvent) => void;
  scriptLineStarted: (info: ScriptLineStartedInfo) => void;
  scriptComplete: (info: { reason: ScriptEndReason }) => void;
}

// ─── Voice Manager Interface ─────────────────────────────────────

export interface VoiceManager {
  start(): Promise<void>;
  stop(): Promise<void>;
  toggleMute(): void;
  beginPushToTalk?(): Promise<void>;
  endPushToTalk?(): Promise<void>;
  readonly isPushToTalkActive?: boolean;
  /** Suppress audio sending (software AEC). No-op if not supported. */
  setSuppressed?(suppressed: boolean): void;
  /** Set callback for speaking state from participant attributes (LiveKit only). */
  setSpeakingStateCallback?(
    cb: (speaking: boolean, metadata?: AudioPlaybackMetadata) => void,
  ): void;
  /** Set callback for audio level updates (0-1) during bot speech. */
  setAudioLevelCallback?(cb: (level: number) => void): void;
  /** Set callback for server-inserted audio gaps (LiveKit only). */
  setAudioGapCallback?(cb: (gap: BotAudioGap) => void): void;
  /** Jitter-buffer counters for the bot's audio track (LiveKit only). */
  getPlaybackStats?(): Promise<BotAudioPlaybackStats | null>;
  readonly isMuted: boolean;
  readonly isActive: boolean;
  dispose(): void;
}

// ─── Memory Types ────────────────────────────────────────────────

export interface MemoryListOptions {
  memoryType?: string;
  status?: string;
  limit?: number;
  offset?: number;
  /** @deprecated Never honoured by the gateway; no longer sent. */
  sortBy?: 'created_at' | 'confidence' | 'last_accessed_at';
  /** @deprecated Never honoured by the gateway; no longer sent. */
  sortOrder?: 'asc' | 'desc';
}

export interface MemoryTimelineOptions {
  startDate?: string;
  endDate?: string;
  groupBy?: 'day' | 'week' | 'month';
}

export interface MemoryGraphOptions {
  includeEntities?: boolean;
  includeCharacterMemories?: boolean;
}

export interface MemorySearchOptions {
  query: string;
  limit?: number;
}

export interface MemoryListResponse {
  memories: MemoryData[];
  total: number;
  limit: number;
  offset: number;
}

export interface MemoryTimelineResponse {
  timeline: { date: string; memories: MemoryData[] }[];
  totalMemories: number;
  groupBy: string;
}

export interface MemoryStatsResponse {
  totalActive: number;
  totalSuperseded: number;
  totalDecayed: number;
  byType: Record<string, number>;
  coreFacts: number;
}

export interface MemoryGraphNode {
  id: string;
  type: 'user' | 'cluster' | 'memory' | 'entity';
  label?: string;
  /** Cluster fields */
  level?: number;
  memoryCount?: number;
  typeDistribution?: Record<string, number>;
  expanded?: boolean;
  parentClusterId?: string | null;
  childClusterIds?: string[];
  labelPending?: boolean;
  /** Memory fields */
  memoryType?: string;
  content?: string;
  confidence?: number;
  clusterId?: string;
  sourceQuote?: string | null;
  sourceConversationId?: string | null;
  createdAt?: string | null;
  accessCount?: number;
  /** Entity fields */
  entityType?: string | null;
  name?: string;
  mentionCount?: number;
  extraData?: Record<string, string>;
}

export interface MemoryGraphEdge {
  source: string;
  target: string;
  type: 'has_cluster' | 'contains' | 'mentions' | 'relationship';
  relationshipType?: string;
  label?: string | null;
  confidence?: number;
}

export interface MemoryGraphResponse {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  stats: {
    totalMemories: number;
    totalEntities: number;
    clusterCount: number;
    clusters: Record<string, number>;
  };
  stale?: boolean;
}

/** One semantic search hit, exactly as the gateway returns it. */
export interface MemorySearchResult {
  memoryId: string;
  /** Similarity to the query (higher is closer). */
  similarity: number;
  content: string;
}

export interface MemorySearchResponse {
  results: MemorySearchResult[];
  query: string;
  total: number;
}

export interface CoreFact {
  id: string;
  userId: string;
  agentId: string;
  playerId: string;
  factKey: string;
  factValue: string;
  sourceMemoryId?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface CoreFactsResponse {
  coreFacts: CoreFact[];
}
