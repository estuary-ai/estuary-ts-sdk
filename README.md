# @estuary-ai/sdk

[![npm](https://img.shields.io/npm/v/@estuary-ai/sdk)](https://www.npmjs.com/package/@estuary-ai/sdk)

Web SDK for the [Estuary](https://www.estuary-ai.com) real-time AI conversation platform. Build applications with persistent AI characters that remember, hear, and see.

## Installation

```bash
npm install @estuary-ai/sdk
```

For LiveKit voice (optional, lower latency):

```bash
npm install @estuary-ai/sdk livekit-client
```

## Quick Start

```typescript
import { EstuaryClient } from '@estuary-ai/sdk';

const client = new EstuaryClient({
  serverUrl: 'https://api.estuary-ai.com',
  apiKey: 'est_your_api_key',
  characterId: 'your-character-id',
  playerId: 'user-123',
});

client.on('botResponse', (response) => {
  process.stdout.write(response.text);
  if (response.isFinal) console.log();
});

await client.connect();
client.sendText('Hello!');
```

## Features

### Text Chat

```typescript
client.sendText('What do you remember about me?');
client.sendText('Just respond in text', true); // textOnly mode
```

### Scripted Lines

Make the character speak exact, prewritten lines (straight to TTS, skipping the LLM):

```typescript
client.sayLine('Welcome back, traveler.');          // TTS audio
client.sayLine('System: connection restored.', true); // text only, no audio
```

For a sequence, use `playScript()` — it paces the lines so each finishes before the next is
sent. (`say_line` interrupts any in-progress speech, so firing several at once would make each
line cut off the previous one.)

```typescript
const script = client.playScript(
  ['Welcome to my shop, traveler!', 'I have wares, if you have coin.', 'Come back anytime.'],
  { textOnly: false, lineGapMs: 250 },
);

client.on('scriptLineStarted', ({ index, text }) => console.log(`line ${index}: ${text}`));
await script.done; // resolves when all lines have been spoken

script.pause();
script.resume();
script.next(); // skip ahead
script.stop(); // halt + interrupt
```

`sayLines(lines, opts)` is a convenience alias of `playScript(lines, opts)`. Lines may be plain
strings or per-line overrides: `{ text: '(a silent stage direction)', textOnly: true }`.

### Voice (WebSocket)

```typescript
const client = new EstuaryClient({
  serverUrl: 'https://api.estuary-ai.com',
  apiKey: 'est_...',
  characterId: '...',
  playerId: '...',
  voiceTransport: 'websocket',
});

await client.connect();
await client.startVoice(); // Requests mic permission
// ... speak, receive audio responses
client.stopVoice();
```

### Voice (LiveKit)

```typescript
const client = new EstuaryClient({
  // ...
  voiceTransport: 'livekit', // or 'auto' to prefer LiveKit
});

await client.connect();
await client.startVoice();
client.toggleMute();
```

### Push-to-talk

Set `voiceMode: 'push_to_talk'` with either voice transport:

```typescript
const client = new EstuaryClient({
  serverUrl: 'https://api.estuary-ai.com',
  apiKey: 'est_...',
  characterId: '...',
  playerId: '...',
  voiceTransport: 'livekit', // 'websocket' also supported
  voiceMode: 'push_to_talk',
});

await client.connect();
await client.startVoice();       // Prepare the microphone; transmission stays off
await client.beginPushToTalk();  // Button down; await readiness before speaking
// Speak while the button is held. Pauses do not submit the turn.
await client.endPushToTalk();    // Button up; finalize one turn, keep voice prepared
// Repeat begin/end for the next turn.
await client.stopVoice();        // End the call and release the microphone
```

Bind release to pointer-up, pointer-cancel, lost pointer capture, and keyboard
key-up/blur as appropriate. A release during a pending press cancels transmission;
check `client.isPushToTalkActive` after awaiting a press before showing a recording
indicator. Duplicate press/release calls are safe. Always handle rejected promises.

LiveKit keeps its room connected between presses. WebSocket prepares a new speech
stream per press and flushes the final captured audio block before release. Await
`beginPushToTalk()` before prompting speech and `endPushToTalk()` before starting a
new turn. A rapid LiveKit re-press may merge with the preceding turn during the
server's release grace period. The microphone can remain acquired between turns;
use `stopVoice()` to release the device.

`toggleMute()` and `suppressMicDuringPlayback` still independently block microphone
transmission; `isMuted` reports the user mute toggle, while `isPushToTalkActive`
reports the held button, including pending readiness. Reconnect/page resume prepares
PTT with the button released. The mode is fixed at client construction because PTT
is sticky for the server session; use a new client/connection to change modes.
On a PTT command timeout, reconnect before retrying so a late command cannot affect
a new turn. The default `voiceMode: 'continuous'` retains automatic turn detection.

### Interrupts

Interrupt the bot's current response (stops audio playback and generation):

```typescript
client.interrupt();                // interrupt current response
client.interrupt('msg_abc123');    // interrupt a specific message
```

### Vision / Camera

Send images for vision processing. The server may also request captures via the `cameraCaptureRequest` event.

```typescript
// Send a camera image proactively
client.sendCameraImage(base64Image, 'image/jpeg');

// Respond to a server-initiated capture request
client.on('cameraCaptureRequest', (request) => {
  const image = captureFrame(); // your capture logic
  client.sendCameraImage(image, 'image/jpeg', request.requestId, request.text);
});
```

### Character Actions

Characters with configured actions trigger them during conversation. The server delivers each action call as a typed `client_action` event (SDK contract v1.9); the SDK emits it as a `characterAction` event as soon as it arrives:

```typescript
client.on('characterAction', (action) => {
  console.log(action.name);      // e.g., "wave"
  console.log(action.params);    // e.g., { target: "user" } — values always strings
  console.log(action.messageId); // correlates with the same turn's botResponse stream
});
```

Actions fire on arrival (they are not synchronized to TTS playback position), typically near the end of the turn's text. Parameter values are validated server-side against the character's declared parameter types and arrive stringified in `params`.

Older backends embedded actions as inline `<action name="wave" target="user"/>` tags in the response text. During the deprecation window the SDK still parses stray tags, strips them from `botResponse.text`, and emits the same `characterAction` event for them. For non-streaming contexts, the legacy `parseActions` utility remains available:

```typescript
import { parseActions } from '@estuary-ai/sdk';

const { actions, cleanText } = parseActions(rawBotText);
```

### Character Info

Fetch character details (name, avatar, 3D model URLs):

```typescript
const character = await client.getCharacter();
console.log(character.name, character.avatar);
```

### Memory & Knowledge Graph

```typescript
const memories = await client.memory.getMemories({ status: 'active', limit: 50 });
const facts = await client.memory.getCoreFacts();
const graph = await client.memory.getGraph({ includeEntities: true });
const timeline = await client.memory.getTimeline({ groupBy: 'week' });
const stats = await client.memory.getStats();
await client.memory.deleteAll(true); // pass true to confirm

// Semantic search (optional second argument: limit, 1 to 50, server default 10)
const { results } = await client.memory.search('favorite food', 5);
for (const hit of results) {
  console.log(hit.memoryId, hit.similarity, hit.content);
}
```

These call the public REST API under `/api/v1/characters/{characterId}/players/{playerId}/memories`, and `getCharacter()` calls `GET /api/v1/characters/{characterId}`. Every REST request carries an `X-Estuary-Client: estuary-ts-sdk/<version>` header (the version is also exported as `SDK_VERSION`).

### Real-Time Memory Extraction

Enable `realtimeMemory` to receive live notifications when the server extracts memories from conversation:

```typescript
const client = new EstuaryClient({
  serverUrl: 'https://api.estuary-ai.com',
  apiKey: 'est_...',
  characterId: '...',
  playerId: '...',
  realtimeMemory: true,
});

client.on('memoryUpdated', (event) => {
  console.log(`Extracted ${event.memoriesExtracted} memories, ${event.factsExtracted} facts`);
  for (const mem of event.newMemories) {
    console.log(`  [${mem.memoryType}] ${mem.content} (confidence: ${mem.confidence})`);
  }
});

await client.connect();
```

### Animation Stream (A2F Lipsync)

Subscribe to Audio2Face animation frames for character lipsync. The hook is in a separate sub-path export so non-React consumers don't need React as a dependency.

> **A2F gate:** Frames only arrive when the session is created with `audioSampleRate: 16000`
> AND the server has `ENABLE_A2F=true`. Without both conditions the worker A2F pipeline is
> skipped and no `botAnimation` events are emitted.

```tsx
"use client";

import { useEffect, useRef } from 'react';
import { EstuaryClient } from '@estuary-ai/sdk';
import { useAnimationStream } from '@estuary-ai/sdk/react';

export function LipsyncHarness() {
  const clientRef = useRef<EstuaryClient | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const utteranceStartRef = useRef<number>(0);

  // NOTE: enableAnimation=true requires audioSampleRate=16000 on the client AND
  // ENABLE_A2F=true on the server. Otherwise the worker A2F gate will not fire.
  useEffect(() => {
    const client = new EstuaryClient({
      serverUrl: 'https://api.estuary-ai.com',
      apiKey: 'est_...',
      characterId: 'your-character-id',
      playerId: 'user-123',
      audioSampleRate: 16000,   // required for the A2F worker gate
      enableAnimation: true,    // propagates enable_animation flag to gateway
    });
    clientRef.current = client;
    audioCtxRef.current = new AudioContext();

    client.on('audioPlaybackStarted', () => {
      // AudioContext.currentTime is an ABSOLUTE monotonic clock.
      // Capture utterance start so getClock returns utterance-relative seconds.
      utteranceStartRef.current = audioCtxRef.current!.currentTime;
    });

    client.connect();
    return () => { client.disconnect(); };
  }, []);

  // getClock: utterance-relative playback position in seconds.
  // For LiveKit transport, replace with: () => livekitAudioElement.currentTime
  // (HTMLAudioElement.currentTime is already utterance-relative — resets per track)
  const getClock = () =>
    (audioCtxRef.current?.currentTime ?? 0) - utteranceStartRef.current;

  const { bufferRef, currentMessageId, framesReceived, healthStatus } =
    useAnimationStream({ client: clientRef.current!, getClock });

  // Render-loop: look up the interpolation pair on every animation frame.
  // bufferRef.current is stable — reading it does NOT trigger React re-renders.
  useEffect(() => {
    let rafId = 0;
    const loop = () => {
      const { prev, next, alpha } = bufferRef.current.pairAt(getClock());
      // Apply prev/next/alpha to blendshape morph targets here (Phase 3 territory).
      if (prev || next) {
        // e.g. applyMorphTargets(prev, next, alpha);
        console.debug({ alpha, prevSeq: prev?.sequence, nextSeq: next?.sequence });
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [bufferRef, getClock]);

  return (
    <div>
      <p>Status: {healthStatus}</p>
      <p>Current message: {currentMessageId ?? '—'}</p>
      <p>Frames received: {framesReceived}</p>
    </div>
  );
}
```

## Events

```typescript
// Connection
client.on('connected', (session) => { /* authenticated */ });
client.on('disconnected', (reason) => { /* lost connection */ });
client.on('reconnecting', (attempt) => { /* reconnect attempt number */ });
client.on('connectionStateChanged', (state) => { /* ConnectionState enum */ });
client.on('authError', (error) => { /* authentication failed */ });

// Conversation
client.on('botResponse', (response) => { /* streaming text (actions auto-stripped) */ });
client.on('botVoice', (voice) => { /* audio chunk */ });
client.on('sttResponse', (stt) => { /* speech-to-text transcript */ });
client.on('interrupt', (data) => { /* response interrupted */ });
client.on('characterAction', (action) => { /* character action (typed client_action event) */ });
client.on('cameraCaptureRequest', (request) => { /* server requests a camera image */ });

// Scripted lines (playScript / sayLines)
client.on('scriptLineStarted', ({ index, text, messageId }) => { /* a scripted line began */ });
client.on('scriptComplete', ({ reason }) => { /* 'finished' | 'stopped' | 'disconnected' | 'interrupted' */ });

// Voice
client.on('voiceStarted', () => { /* voice session began */ });
client.on('voiceStopped', () => { /* voice session ended */ });
client.on('livekitConnected', (room) => { /* joined LiveKit room */ });
client.on('livekitDisconnected', () => { /* left LiveKit room */ });

// Audio playback
client.on('audioPlaybackStarted', (messageId) => { /* bot audio started playing */ });
client.on('audioPlaybackComplete', (messageId) => { /* bot audio finished playing */ });
// LiveKit only: silence the server inserted because TTS stalled mid-reply
client.on('botAudioGap', ({ messageId, atMs, silenceMs, final }) => { /* hold animation at atMs */ });

// Memory
client.on('memoryUpdated', (event) => { /* real-time memory extraction */ });

// Errors & limits
client.on('error', (error) => { /* EstuaryError */ });
client.on('quotaExceeded', (data) => { /* rate limited */ });
```

### Keeping animation in sync with LiveKit audio

A LiveKit `<audio>` element's `currentTime` counts every sample played out,
including those WebRTC's jitter buffer conceals or inserts to stretch audio, and
the server pads TTS stalls with silence that animation streams don't contain. A
clock built on raw `currentTime` therefore drifts ahead of the speech over a long
reply. To follow the speech itself:

```typescript
const stats = await client.getBotAudioPlaybackStats(); // poll ~10x per second
// seconds played that were not speech, since session start:
const notSpeechS = stats
  ? (stats.concealedSamples + stats.insertedSamplesForDeceleration
      - stats.removedSamplesForAcceleration) / stats.sampleRate
  : 0;
// speech clock = currentTime elapsed since your anchor − notSpeechS gained since the anchor,
// then hold at each botAudioGap's atMs for its silenceMs (indefinitely while !final).
```

## Error Handling

Errors are instances of `EstuaryError` with a typed `code` field:

```typescript
import { EstuaryError, ErrorCode } from '@estuary-ai/sdk';

client.on('error', (error) => {
  if (error instanceof EstuaryError) {
    switch (error.code) {
      case ErrorCode.NOT_CONNECTED:
      case ErrorCode.CONNECTION_FAILED:
      case ErrorCode.CONNECTION_TIMEOUT:
        // connection issues
        break;
      case ErrorCode.AUTH_FAILED:
        // bad API key or character ID
        break;
      case ErrorCode.MICROPHONE_DENIED:
        // user denied mic permission
        break;
    }
  }
});

client.on('authError', (message) => {
  console.error('Authentication failed:', message);
});
```

REST calls (`client.memory.*`, `client.getCharacter()`) reject with `ErrorCode.REST_ERROR`; the HTTP status is in `error.message` and the parsed response body is in `error.details`. An API key that lacks the scope a call needs (for example `memories:read`) gets `403` with `details.detail = { error: 'insufficient_scope', requiredScope: '...' }`. Keys created before scopes existed hold every scope.

## Configuration

```typescript
interface EstuaryConfig {
  serverUrl: string;           // Server URL
  apiKey?: string;             // API key (est_...). Or sessionToken, or tokenProvider
  sessionToken?: string;       // Share-link session (sst_...)
  tokenProvider?: TokenProvider; // End-user devices: short-lived grants from your backend
  characterId: string;         // Character ID
  playerId: string;            // End user ID (ignored with tokenProvider: the grant's own)
  audioSampleRate?: number;    // Default: 24000
  autoReconnect?: boolean;     // Default: true
  maxReconnectAttempts?: number; // Default: 5
  reconnectDelayMs?: number;   // Default: 2000
  debug?: boolean;             // Default: false
  voiceTransport?: 'websocket' | 'livekit' | 'auto'; // Default: 'auto'
  voiceMode?: 'continuous' | 'push_to_talk'; // Default: 'continuous'
  realtimeMemory?: boolean;    // Enable real-time memory extraction events. Default: false
  suppressMicDuringPlayback?: boolean; // Mute mic while bot audio plays (software AEC). Default: false
  autoInterruptOnSpeech?: boolean;     // Interrupt bot audio when user speaks. Default: true
  manageBrowserLifecycle?: boolean;    // Release voice on page hide, resume on page show. Default: true
  resumeVoiceOnReconnect?: boolean;    // Restart voice after an unexpected disconnect + reconnect. Default: true
  capabilities?: SessionCapabilities;  // Per-session device capability declaration
}

interface SessionCapabilities {
  version?: string;     // Schema version, defaults to "1"
  camera?: boolean;     // Device has a usable camera
  microphone?: boolean; // Device has a usable microphone
  speaker?: boolean;    // Device has a usable speaker
}
```

### Client tokens (end-user devices)

A browser or app you ship must never hold your `est_` API key. Keep the key on
your backend, which mints a short-lived, restricted `ect_` grant per visitor
through `POST /api/v1/client-tokens`
([docs](https://docs.estuary-ai.com/docs/platform/client-tokens)). Give the SDK a
`tokenProvider` that asks your backend for one:

```typescript
import { EstuaryClient, type ClientCredential } from '@estuary-ai/sdk';

let sessionId: string | undefined;

const client = new EstuaryClient({
  serverUrl: 'https://api.estuary-ai.com',
  characterId: 'your-approved-character-id',
  playerId: '', // the grant's own playerId is used
  tokenProvider: async (): Promise<ClientCredential> => {
    // Your backend, with your own auth. Pass the sessionId back so it renews
    // the same session rather than starting a new one.
    const res = await fetch('/api/estuary-token', { method: 'POST', body: JSON.stringify({ sessionId }) });
    const data = await res.json(); // what /client-tokens returned
    sessionId = data.sessionId;
    return { token: data.clientToken, playerId: data.playerId, expiresAt: data.expiresAt };
  },
});
await client.connect();
```

The SDK caches the grant, uses it for the socket and for REST (as
`Authorization: Bearer`), and renews it on the live socket 30 seconds before it
expires, so a conversation outlasts any one grant (60 to 900 seconds). It
reconnects with a fresh grant. If your backend or the gateway refuses a renewal,
the session ends with `authError` `credential_renewal_failed`. `client.memory`
is available once `connect()` resolves. Changing profiles needs a new client.

### Capability Declaration

Tell the server what the device can physically do. The server hides tools that require a missing capability — e.g. `request_camera_image` is suppressed when `camera: false`, so the LLM won't ask to see the camera on text-only clients.

When `capabilities` is omitted, the server defaults every field to `true` for backward compatibility — existing clients keep working unchanged.

```typescript
const client = new EstuaryClient({
  serverUrl, apiKey, characterId, playerId,
  capabilities: {
    camera: false,    // No camera on this client (e.g. share link, text-only widget)
    microphone: true,
    speaker: true,
  },
});
```

### Page Lifecycle (browsers)

By default the SDK manages the browser page lifecycle for voice sessions. When the page is hidden or dismissed (home button, tab switch, iOS App Clip close), voice is released — the LiveKit room is left so character audio and billing stop immediately. When the page becomes visible again, voice resumes automatically, reconnecting the socket first when the backgrounded one has gone stale. The same applies to unexpected disconnects: voice restarts once the connection is re-established.

`voiceStopped`/`voiceStarted` events fire on these transitions, so apps can keep UI state (mute buttons, indicators) in sync. Continuous voice resumes unmuted; PTT resumes with the talk button released. Re-apply your mute state in a `voiceStarted` handler if your UI has one. Set `manageBrowserLifecycle: false` and/or `resumeVoiceOnReconnect: false` to handle these yourself.

## Runtime Properties

```typescript
client.connectionState     // ConnectionState enum (Disconnected, Connecting, Connected, ...)
client.isConnected         // boolean shorthand
client.isVoiceActive       // true while voice session is running
client.isMuted             // current mute state
client.isPushToTalkActive  // talk button held (including pending readiness)
client.suppressMicDuringPlayback // get/set at runtime without reconnecting
client.session             // SessionInfo | null after connect
```

## Exports

Key exports:

```typescript
// Client
import { EstuaryClient } from '@estuary-ai/sdk';

// Errors
import { EstuaryError, ErrorCode } from '@estuary-ai/sdk';

// Enums
import { ConnectionState } from '@estuary-ai/sdk';

// Utilities
import { parseActions } from '@estuary-ai/sdk';

// Types (import type)
import type {
  EstuaryConfig,
  ClientCredential,
  TokenProvider,
  SessionInfo,
  CharacterInfo,
  BotResponse,
  BotVoice,
  SttResponse,
  InterruptData,
  CameraCaptureRequest,
  CharacterAction,
  QuotaExceededData,
  MemoryData,
  MemoryUpdatedEvent,
  EstuaryEventMap,
  ParsedAction,
  MemoryClient,
} from '@estuary-ai/sdk';
```

### Sub-path exports

The React hook ships under a sub-path export to keep the core package React-free for non-React consumers:

```typescript
import { useAnimationStream } from '@estuary-ai/sdk/react';
import type { UseAnimationStreamOptions, UseAnimationStreamReturn, AnimationHealthStatus } from '@estuary-ai/sdk/react';
```

## React / Next.js

The SDK uses browser APIs, so it must be used in client components. In Next.js App Router:

```tsx
"use client";

import { useEffect, useRef } from 'react';
import { EstuaryClient } from '@estuary-ai/sdk';

export default function Chat() {
  const clientRef = useRef<EstuaryClient | null>(null);

  useEffect(() => {
    const client = new EstuaryClient({
      serverUrl: 'https://api.estuary-ai.com',
      apiKey: 'est_...',
      characterId: '...',
      playerId: 'user-123',
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
    };
  }, []);

  return <div>...</div>;
}
```

If using `next/dynamic` with `ssr: false`, the importing page must also be a client component in Next.js 16+.

## Guardrail notifications

Guarded replies can emit a passive safety notification:

```ts
client.on('guardrailEvent', event => console.log(event.action, event.messageId));
```

The rejected content was withheld before delivery. Keep approved audio and text playing; do not interrupt the character in response to this notification. Incident history is available from `GET /api/v1/characters/{characterId}/moderation-events`.

## Requirements

- Node.js 18+ or modern browser
- Estuary account with API key and Character ID
- `useAnimationStream` requires React 18+ or 19+ as a peer dependency; the core SDK has no React dependency

## Documentation

Full documentation at [docs.estuary-ai.com](https://docs.estuary-ai.com/docs/typescript-sdk/getting-started).

## License

MIT
