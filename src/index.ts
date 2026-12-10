// Main client
export { EstuaryClient } from './client';

// SDK version (also sent as the X-Estuary-Client REST header)
export { SDK_VERSION } from './version';

// Errors
export { EstuaryError, ErrorCode } from './errors';

// Restricted client credentials (SDK_CONTRACT v1.31)
export type { ClientCredential, TokenProvider } from './credentials';

// Types — public interfaces and enums
export type {
  EstuaryConfig,
  VoiceTransport,
  VoiceMode,
  SessionCapabilities,
  SessionInfo,
  CharacterInfo,
  BotResponse,
  GuardrailEvent,
  BotVoice,
  AudioPlaybackMetadata,
  BotAudioGap,
  BotAudioPlaybackStats,
  BotAnimation,
  BotPose,
  MhrRigDescriptor,
  AnimationCapabilities,
  SttResponse,
  InterruptData,
  QuotaExceededData,
  SessionTimeoutData,
  VoiceTimeoutData,
  LiveKitTokenResponse,
  CameraCaptureRequest,
  CharacterAction,
  ScriptLine,
  ScriptOptions,
  ScriptController,
  ScriptEndReason,
  ScriptState,
  ScriptLineStartedInfo,
  EstuaryEventMap,
  VoiceManager,
  MemoryListOptions,
  MemoryTimelineOptions,
  MemoryGraphOptions,
  MemorySearchOptions,
  MemoryListResponse,
  MemoryTimelineResponse,
  MemoryStatsResponse,
  MemoryGraphNode,
  MemoryGraphEdge,
  MemoryGraphResponse,
  MemorySearchResult,
  MemorySearchResponse,
  CoreFact,
  CoreFactsResponse,
  MemoryData,
  MemoryUpdatedEvent,
  ShareOpenResponse,
} from './types';

export { ConnectionState, BODY_RIG_ID } from './types';

// Animation subsystem
export { AnimationFrameBuffer } from './animation';
export type { FramePair, AnimationFrameBufferOptions } from './animation';

// Action parsing utilities
export { parseActions } from './utils/action-parser';
export type { ParsedAction } from './utils/action-parser';

// Memory client (so users can type `client.memory` properly)
export type { MemoryClient } from './rest/memory-client';

// Character client
export type { CharacterClient } from './rest/character-client';
