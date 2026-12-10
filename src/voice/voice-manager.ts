import type { VoiceManager, VoiceTransport, VoiceMode, AudioProcessingOptions } from '../types';
import type { SocketManager } from '../connection/socket-manager';
import type { Logger } from '../utils/logger';

export type { VoiceManager };

async function isLiveKitAvailable(): Promise<boolean> {
  try {
    await import('livekit-client');
    return true;
  } catch {
    return false;
  }
}

export interface VoiceManagerResult {
  manager: VoiceManager;
  resolvedTransport: 'websocket' | 'livekit';
}

export async function createVoiceManager(
  transport: VoiceTransport,
  socketManager: SocketManager,
  sampleRate: number,
  logger: Logger,
  voiceMode: VoiceMode = 'continuous',
  audioProcessing?: AudioProcessingOptions,
): Promise<VoiceManagerResult | null> {
  if (transport === 'websocket') {
    const { WebSocketVoiceManager } = await import('./websocket-voice');
    return { manager: new WebSocketVoiceManager(socketManager, sampleRate, logger, voiceMode, audioProcessing), resolvedTransport: 'websocket' };
  }

  if (transport === 'livekit') {
    if (await isLiveKitAvailable()) {
      const { LiveKitVoiceManager } = await import('./livekit-voice');
      return { manager: new LiveKitVoiceManager(socketManager, logger, voiceMode, audioProcessing), resolvedTransport: 'livekit' };
    }
    logger.warn('livekit-client not installed, falling back to WebSocket voice');
    const { WebSocketVoiceManager } = await import('./websocket-voice');
    return { manager: new WebSocketVoiceManager(socketManager, sampleRate, logger, voiceMode, audioProcessing), resolvedTransport: 'websocket' };
  }

  // auto: prefer LiveKit if available, else WebSocket
  if (transport === 'auto') {
    if (await isLiveKitAvailable()) {
      const { LiveKitVoiceManager } = await import('./livekit-voice');
      return { manager: new LiveKitVoiceManager(socketManager, logger, voiceMode, audioProcessing), resolvedTransport: 'livekit' };
    }
    const { WebSocketVoiceManager } = await import('./websocket-voice');
    return { manager: new WebSocketVoiceManager(socketManager, sampleRate, logger, voiceMode, audioProcessing), resolvedTransport: 'websocket' };
  }

  return null;
}
