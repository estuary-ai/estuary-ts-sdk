// Main client
export { EstuaryClient } from './client';

// Errors
export { EstuaryError, ErrorCode } from './errors';

// Types — public interfaces and enums
export type {
  EstuaryConfig,
  VoiceTransport,
  SessionCapabilities,
  SessionInfo,
  CharacterInfo,
  BotResponse,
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
