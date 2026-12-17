import { InvalidArgumentError, UnsupportedFunctionalityError, type TranscriptionModelV4StreamPart } from '@ai-sdk/provider';
import type { WebSocketConstructor, WebSocketLike } from '@ai-sdk/provider-utils';
import { describe, expect, it, vi } from 'vitest';
import type { AirCapsConfig } from './aircaps-config';
import { AirCapsLiveTranscriptionModel } from './aircaps-live-transcription-model';
import { createAirCaps } from './index';

type ServerEvent = Record<string, unknown>;

// As Live-1 sends it: `end_of_turn` here is the session's settings, not a flag.
const READY: ServerEvent = {
  type: 'ready',
  model: 'aircaps-live-1',
  language: 'en-US',
  sample_rate: 16000,
  encoding: 'pcm_s16le',
  end_of_turn: { mode: 'balanced', threshold: 0.5, min_turn_silence_ms: 80, max_turn_silence_ms: 2560, vad_threshold: 0.65 },
};

/** A fake Live-1 server: `ready` after `start`, scripted events after the audio, then `finished` and close. */
class FakeLive1 implements WebSocketLike {
  static instances: FakeLive1[] = [];
  static afterAudio: ServerEvent[] = [];
  static onStart: ServerEvent[] = [READY];
  readyState = 0;
  bufferedAmount = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readonly text: Record<string, unknown>[] = [];
  readonly audio: Uint8Array[] = [];

  constructor(
    readonly url: string | URL,
    readonly protocols?: string | string[],
    readonly options?: { headers?: Record<string, string | undefined> },
  ) {
    FakeLive1.instances.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  send(data: string | Uint8Array | ArrayBuffer) {
    if (typeof data !== 'string') {
      this.audio.push(new Uint8Array(data as Uint8Array));
      return;
    }
    const message = JSON.parse(data);
    this.text.push(message);
    if (message.type === 'start') FakeLive1.onStart.forEach(e => this.emit(e));
    if (message.type === 'finish') {
      FakeLive1.afterAudio.forEach(e => this.emit(e));
      this.emit({ type: 'finished', audio_ms: 3000, billed_ms: 3000 });
      setTimeout(() => this.close(1000));
    }
  }

  emit(event: ServerEvent) {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }));
  }

  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }

  static reset(afterAudio: ServerEvent[] = [], onStart?: ServerEvent[]) {
    FakeLive1.instances = [];
    FakeLive1.afterAudio = afterAudio;
    FakeLive1.onStart = onStart ?? [READY];
  }
}

const tokenFetch = vi.fn(async (url: RequestInfo | URL) => {
  const href = String(url);
  if (href.endsWith('/realtime/token')) return Response.json({ object: 'realtime_token', token: 'rt-test' });
  if (href.includes('/realtime/endpoint')) return Response.json({ websocket_url: 'wss://live1.example.test/v1/realtime' });
  return new Response('not found', { status: 404 });
});

function liveModel(overrides: Partial<AirCapsConfig> = {}) {
  return new AirCapsLiveTranscriptionModel('aircaps-live-1', {
    provider: 'aircaps.transcription',
    url: ({ path }) => `https://api.aircaps.com/v1${path}`,
    headers: { authorization: 'Bearer test-key' },
    fetch: tokenFetch as unknown as typeof fetch,
    webSocket: FakeLive1 as unknown as WebSocketConstructor,
    ...overrides,
  });
}

function audioStream(chunks: (Uint8Array | string)[]) {
  return new ReadableStream<Uint8Array | string>({
    start(controller) {
      chunks.forEach(c => controller.enqueue(c));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<TranscriptionModelV4StreamPart>) {
  const parts: TranscriptionModelV4StreamPart[] = [];
  for await (const part of stream as unknown as AsyncIterable<TranscriptionModelV4StreamPart>) parts.push(part);
  return parts;
}

const PCM = { type: 'audio/pcm', rate: 16000 };

describe('AirCaps AI Live-1 streaming', () => {
  it('connects with a client token on the main address when no WebSocket class is given', async () => {
    FakeLive1.reset();
    vi.stubGlobal("WebSocket", FakeLive1);
    const { stream } = await liveModel({ webSocket: undefined }).doStream({
      audio: audioStream([new Uint8Array(640)]),
      inputAudioFormat: PCM,
    });
    await collect(stream);

    const socket = FakeLive1.instances[0];
    expect(String(socket.url)).toBe('wss://api.aircaps.com/v1/realtime?token=rt-test');
    expect(socket.options?.headers ?? {}).toEqual({});
    vi.unstubAllGlobals();
  });

  it('looks up the nearest server and sends the API key when the WebSocket class sends headers', async () => {
    FakeLive1.reset();
    const { stream } = await liveModel().doStream({
      audio: audioStream([new Uint8Array(640)]),
      inputAudioFormat: PCM,
      providerOptions: { aircaps: { language: 'es' } },
    });
    await collect(stream);

    const lookup = tokenFetch.mock.calls.map(c => String(c[0])).find(u => u.includes('/realtime/endpoint'));
    expect(lookup).toBe('https://api.aircaps.com/v1/realtime/endpoint?model=aircaps-live-1&language=es');
    const socket = FakeLive1.instances[0];
    expect(String(socket.url)).toBe('wss://live1.example.test/v1/realtime');
    expect(socket.options?.headers?.authorization).toBe('Bearer test-key');
  });

  it('uses the main address with the API key for sessions with key terms, which not every server takes', async () => {
    FakeLive1.reset();
    tokenFetch.mockClear();
    const { stream } = await liveModel().doStream({
      audio: audioStream([]),
      inputAudioFormat: PCM,
      providerOptions: { aircaps: { keyterms: ['AirCaps'] } },
    });
    await collect(stream);

    expect(tokenFetch).not.toHaveBeenCalled();
    const socket = FakeLive1.instances[0];
    expect(String(socket.url)).toBe('wss://api.aircaps.com/v1/realtime');
    expect(socket.options?.headers?.authorization).toBe('Bearer test-key');
  });

  it('starts the session with end-of-turn detection on by default and the options given', async () => {
    FakeLive1.reset();
    const { stream } = await liveModel().doStream({
      audio: audioStream([]),
      inputAudioFormat: PCM,
      providerOptions: {
        aircaps: { keyterms: ['AirCaps'], smartFormat: true, backgroundSuppression: false, endOfTurnMode: 'min_latency' },
      },
    });
    await collect(stream);

    expect(FakeLive1.instances[0].text[0]).toEqual({
      type: 'start',
      model: 'aircaps-live-1',
      encoding: 'pcm_s16le',
      sample_rate: 16000,
      channels: 1,
      language: 'en',
      keyterms: ['AirCaps'],
      smart_format: true,
      background_suppression: false,
      end_of_turn: true,
      end_of_turn_mode: 'min_latency',
    });
  });

  it('leaves end-of-turn detection out when it is turned off', async () => {
    FakeLive1.reset();
    const { stream } = await liveModel().doStream({
      audio: audioStream([]),
      inputAudioFormat: PCM,
      providerOptions: { aircaps: { endOfTurn: false } },
    });
    await collect(stream);

    expect(FakeLive1.instances[0].text[0]).not.toHaveProperty('end_of_turn');
  });

  it('sends audio as even 20 ms frames, keeps an odd byte for the next chunk, then finishes', async () => {
    FakeLive1.reset();
    const odd = new Uint8Array(1001).map((_, i) => i % 251);
    const rest = new Uint8Array(279).map((_, i) => (1001 + i) % 251);
    const { stream } = await liveModel().doStream({
      audio: audioStream([odd, rest, Buffer.from(new Uint8Array(640)).toString('base64')]),
      inputAudioFormat: PCM,
    });
    await collect(stream);

    const socket = FakeLive1.instances[0];
    expect(socket.audio.map(f => f.byteLength)).toEqual([640, 360, 280, 640]);
    expect(socket.audio.every(f => f.byteLength % 2 === 0)).toBe(true);
    const sent = new Uint8Array(1280);
    let offset = 0;
    for (const frame of socket.audio.slice(0, 3)) {
      sent.set(frame, offset);
      offset += frame.byteLength;
    }
    expect(Array.from(sent)).toEqual(Array.from({ length: 1280 }, (_, i) => i % 251));
    expect(socket.text.at(-1)).toEqual({ type: 'finish' });
  });

  it('paces audio to real time, at most one second ahead', async () => {
    FakeLive1.reset();
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const { stream } = await liveModel({ _internal: { sleep, now: () => clock } }).doStream({
      audio: audioStream([new Uint8Array(3 * 32000)]),
      inputAudioFormat: PCM,
    });
    await collect(stream);

    const waited = sleep.mock.calls.reduce((sum, [ms]) => sum + (ms as number), 0);
    expect(waited).toBeGreaterThan(1900);
    expect(waited).toBeLessThan(2100);
  });

  it('streams partials and turn finals, then a finish with the whole transcript and usage', async () => {
    FakeLive1.reset([
      { type: 'transcript', text: 'Hi', is_final: false },
      { type: 'transcript', text: 'Hi Dana', is_final: false },
      { type: 'transcript', text: 'Hi Dana', is_final: true, end_of_turn: true, reason: 'model', end_of_turn_confidence: 0.8 },
      { type: 'transcript', text: 'Hi Dana. Sure', is_final: false },
      { type: 'transcript', text: 'Hi Dana. Sure.', is_final: true, end_of_turn: false, reason: 'manual' },
    ]);
    const { stream } = await liveModel().doStream({ audio: audioStream([]), inputAudioFormat: PCM });
    const parts = await collect(stream);

    expect(parts.filter(p => p.type !== 'response-metadata')).toEqual([
      { type: 'stream-start', warnings: [] },
      { type: 'transcript-partial', id: '0', text: 'Hi' },
      { type: 'transcript-partial', id: '0', text: 'Hi Dana' },
      {
        type: 'transcript-final',
        id: '0',
        text: 'Hi Dana',
        providerMetadata: { aircaps: { endOfTurn: true, reason: 'model', endOfTurnConfidence: 0.8 } },
      },
      { type: 'transcript-partial', id: '1', text: 'Sure' },
      {
        type: 'transcript-final',
        id: '1',
        text: 'Sure.',
        providerMetadata: { aircaps: { endOfTurn: false, reason: 'manual' } },
      },
      {
        type: 'finish',
        text: 'Hi Dana. Sure.',
        segments: [],
        language: 'en',
        durationInSeconds: 3,
        usage: { audioMs: 3000, billedMs: 3000 },
      },
    ]);
  });

  it('fails the stream with the Live-1 error code and message', async () => {
    FakeLive1.reset([], [{ type: 'error', code: 'quota_unavailable', message: 'too many live sessions' }]);
    const { stream } = await liveModel().doStream({ audio: audioStream([]), inputAudioFormat: PCM });

    await expect(collect(stream)).rejects.toThrow('quota_unavailable: too many live sessions');
  });

  it('warns about options Live-1 does not take', async () => {
    FakeLive1.reset();
    const { stream } = await liveModel().doStream({
      audio: audioStream([]),
      inputAudioFormat: PCM,
      providerOptions: { aircaps: { diarize: true } },
    });
    const parts = await collect(stream);

    expect(parts[0]).toEqual({
      type: 'stream-start',
      warnings: [
        { type: 'unsupported', feature: 'providerOptions.aircaps.diarize', details: 'aircaps-live-1 does not support this option.' },
      ],
    });
  });

  it('accepts only 16 kHz PCM', async () => {
    await expect(
      liveModel().doStream({ audio: audioStream([]), inputAudioFormat: { type: 'audio/pcm', rate: 48000 } }),
    ).rejects.toThrow(InvalidArgumentError);
  });

  it('points file transcription at the async model', async () => {
    await expect(liveModel().doGenerate()).rejects.toThrow(UnsupportedFunctionalityError);
  });

  it('is what the provider returns for aircaps-live-1', () => {
    const model = createAirCaps({ apiKey: 'k' }).transcription('aircaps-live-1');
    expect(model).toBeInstanceOf(AirCapsLiveTranscriptionModel);
    expect(typeof model.doStream).toBe('function');
  });
});
