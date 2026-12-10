import { describe, expect, it } from 'vitest';

import { BODY_RIG_ID, toBotPose, toSessionInfo } from '../src/types';
import type { WireBotPose, WireSessionInfo } from '../src/types';

// SDK_CONTRACT 1.65 body_animation_stream: rig mhr126, flat quats, descriptor in session_info.

describe('toBotPose (mhr126)', () => {
  it('maps the flat quats frame and drops nothing', () => {
    const quats = Array.from({ length: 126 * 4 }, (_, i) => i / 1000);
    const wire: WireBotPose = {
      message_id: 'm-1',
      sequence: 8,
      time_code_sec: 8 / 30,
      fps: 30,
      quats,
      hips_world: [0.01, 0, -0.02],
      emit_epoch_ms: 1714000000000,
      is_final: false,
    };
    const pose = toBotPose(wire);
    expect(pose).toEqual({
      messageId: 'm-1',
      sequence: 8,
      timeCodeSec: 8 / 30,
      fps: 30,
      quats,
      hipsWorld: [0.01, 0, -0.02],
      emitEpochMs: 1714000000000,
      isFinal: false,
    });
    expect(pose.quats).toHaveLength(504);
    expect('bones' in pose).toBe(false);
  });

  it('keeps the terminator shape', () => {
    const pose = toBotPose({
      message_id: 'm-1',
      sequence: -1,
      time_code_sec: 0,
      fps: 30,
      quats: [],
      hips_world: [0, 0, 0],
      emit_epoch_ms: 1,
      is_final: true,
    });
    expect(pose.quats).toEqual([]);
    expect(pose.isFinal).toBe(true);
  });
});

describe('toSessionInfo animation capabilities', () => {
  const base = {
    session_id: 's',
    conversation_id: 'c',
    character_id: 'ch',
    player_id: 'p',
  };

  it('maps the body rig descriptor to camelCase', () => {
    const wire: WireSessionInfo = {
      ...base,
      animation_capabilities: {
        face: { active: true, provider: 'a2f' },
        body: {
          active: true,
          provider: 'gesturesync',
          rig: 'mhr126',
          rig_version: 'mhr126-0123456789abcdef',
          descriptor: {
            joint_names: ['root', 'l_upleg'],
            parents: [-1, 0],
            rest_local_translations_m: [
              [0, 0, 0],
              [0.1, -0.05, 0],
            ],
            rest_local_quats_xyzw: [
              [0, 0, 0, 1],
              [0, 0.1, 0, 0.995],
            ],
          },
        },
      },
    };
    const info = toSessionInfo(wire);
    expect(info.animationCapabilities?.face).toEqual({ active: true, provider: 'a2f' });
    const body = info.animationCapabilities?.body;
    expect(body?.rig).toBe(BODY_RIG_ID);
    expect(body?.rigVersion).toBe('mhr126-0123456789abcdef');
    expect(body?.descriptor).toEqual({
      jointNames: ['root', 'l_upleg'],
      parents: [-1, 0],
      restLocalTranslationsM: [
        [0, 0, 0],
        [0.1, -0.05, 0],
      ],
      restLocalQuatsXyzw: [
        [0, 0, 0, 1],
        [0, 0.1, 0, 0.995],
      ],
    });
  });

  it('omits animationCapabilities when the server sends none', () => {
    expect(toSessionInfo(base).animationCapabilities).toBeUndefined();
  });

  it('leaves descriptor undefined for an inactive body', () => {
    const info = toSessionInfo({
      ...base,
      animation_capabilities: { body: { active: false, provider: 'gesturesync', rig: 'mhr126' } },
    });
    expect(info.animationCapabilities?.body?.active).toBe(false);
    expect(info.animationCapabilities?.body?.descriptor).toBeUndefined();
  });
});
