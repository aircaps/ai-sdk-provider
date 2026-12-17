import {
  InvalidArgumentError,
  UnsupportedFunctionalityError,
  type JSONObject,
  type SharedV4Warning,
  type TranscriptionModelV4,
  type TranscriptionModelV4StreamPart,
} from '@ai-sdk/provider';
import {
  combineHeaders,
  connectToWebSocket,
  convertBase64ToUint8Array,
  createJsonResponseHandler,
  getFromApi,
  parseProviderOptions,
  postJsonToApi,
  resolve,
  safeParseJSON,
  serializeModelOptions,
  toWebSocketUrl,
  waitForWebSocketBufferDrain,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
  type WebSocketConnection,
  type WebSocketLike,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';
import type { AirCapsConfig } from './aircaps-config';
import { aircapsFailedResponseHandler } from './aircaps-error';
import { aircapsLiveTranscriptionModelOptions } from './aircaps-live-transcription-model-options';

type StreamOptions = Parameters<NonNullable<TranscriptionModelV4['doStream']>>[0];
type StreamResult = Awaited<ReturnType<NonNullable<TranscriptionModelV4['doStream']>>>;

const SAMPLE_RATE = 16000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
// Live-1 takes audio in real time and allows a 2 s burst: stay at most 1 s ahead of the clock.
const MAX_LEAD_SECONDS = 1;
const FRAME_BYTES = 640; // 20 ms, the recommended frame
const PING_INTERVAL_MS = 20_000; // the server closes a session after 45 s without a message
const READY_TIMEOUT_MS = 15_000;
// The model may punctuate the end of the previous turn once it hears more: not part of the next turn.
const LEADING_PUNCTUATION = /^[\s.,!?;:。！？、，；：．।॥]+/u;
const LIVE_OPTION_KEYS = new Set(Object.keys(aircapsLiveTranscriptionModelOptions.shape));

export class AirCapsLiveTranscriptionModel implements TranscriptionModelV4 {
  readonly specificationVersion = 'v4';

  get provider(): string {
    return this.config.provider;
  }

  static [WORKFLOW_SERIALIZE](model: AirCapsLiveTranscriptionModel) {
    return serializeModelOptions({ modelId: model.modelId, config: model.config });
  }

  static [WORKFLOW_DESERIALIZE](options: { modelId: string; config: AirCapsConfig }) {
    return new AirCapsLiveTranscriptionModel(options.modelId, options.config);
  }

  constructor(
    readonly modelId: string,
    private readonly config: AirCapsConfig,
  ) {}

  async doGenerate(): Promise<never> {
    throw new UnsupportedFunctionalityError({
      functionality: `file transcription with ${this.modelId}`,
      message: `${this.modelId} transcribes live audio with streamTranscription(). Use a5s-async-v1 for files.`,
    });
  }

  async doStream(options: StreamOptions): Promise<StreamResult> {
    const { type, rate } = options.inputAudioFormat;
    if (type !== 'audio/pcm' || rate !== SAMPLE_RATE) {
      throw new InvalidArgumentError({
        argument: 'inputAudioFormat',
        message: 'AirCaps AI Live-1 takes audio/pcm (16-bit little-endian, mono) at a 16000 Hz sample rate.',
      });
    }

    const settings = await parseProviderOptions({
      provider: 'aircaps',
      providerOptions: options.providerOptions,
      schema: aircapsLiveTranscriptionModelOptions,
    });
    const warnings: SharedV4Warning[] = Object.keys(options.providerOptions?.aircaps ?? {})
      .filter(key => !LIVE_OPTION_KEYS.has(key))
      .map(key => ({
        type: 'unsupported' as const,
        feature: `providerOptions.aircaps.${key}`,
        details: `${this.modelId} does not support this option.`,
      }));

    const language = settings?.language ?? 'en';
    const endOfTurn = settings?.endOfTurn ?? true;
    const start: JSONObject = {
      type: 'start',
      model: this.modelId,
      encoding: 'pcm_s16le',
      sample_rate: SAMPLE_RATE,
      channels: 1,
      language,
      ...(settings?.keyterms?.length ? { keyterms: settings.keyterms } : {}),
      ...(settings?.smartFormat ? { smart_format: true } : {}),
      ...(settings?.backgroundSuppression === false ? { background_suppression: false } : {}),
      ...(endOfTurn
        ? {
            end_of_turn: true,
            end_of_turn_mode: settings?.endOfTurnMode ?? 'balanced',
            ...(settings?.endOfTurnThreshold != null ? { end_of_turn_threshold: settings.endOfTurnThreshold } : {}),
            ...(settings?.minTurnSilenceMs != null ? { min_turn_silence_ms: settings.minTurnSilenceMs } : {}),
            ...(settings?.maxTurnSilenceMs != null ? { max_turn_silence_ms: settings.maxTurnSilenceMs } : {}),
            ...(settings?.vadThreshold != null ? { vad_threshold: settings.vadThreshold } : {}),
          }
        : {}),
    };

    const { url, headers } = await this.connection(language, Boolean(settings?.keyterms?.length), options);
    const timestamp = this.config._internal?.currentDate?.() ?? new Date();
    const sleep = this.config._internal?.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
    const modelId = this.modelId;
    const now = this.config._internal?.now ?? Date.now;
    const webSocket = this.config.webSocket;
    let finished = false;
    let cleanup: () => void = () => {};

    return {
      request: { body: start },
      response: { timestamp, modelId },
      stream: new ReadableStream<TranscriptionModelV4StreamPart>({
        start(controller) {
          let connection: WebSocketConnection | undefined;
          let openSocket: WebSocketLike | undefined;
          let reader: ReadableStreamDefaultReader<Uint8Array | string> | undefined;
          let ping: ReturnType<typeof setInterval> | undefined;
          let readyTimer: ReturnType<typeof setTimeout> | undefined;
          let lastSentAt = Date.now();
          let ready = false;
          let text = '';
          let finalLength = 0;
          let segment = 0;
          let lastPartial = '';
          let audioMs: number | undefined;
          let usage: JSONObject | undefined;

          cleanup = () => {
            clearInterval(ping);
            clearTimeout(readyTimer);
            void (reader != null ? reader.cancel() : options.audio.cancel()).catch(() => {});
            connection?.close(1000);
          };
          const fail = (error: unknown) => {
            if (finished) return;
            finished = true;
            controller.error(error);
            cleanup();
          };
          const finish = () => {
            if (finished) return;
            finished = true;
            controller.enqueue({
              type: 'finish',
              text: text.trim(),
              segments: [],
              language: language === 'auto' ? undefined : language,
              ...(audioMs != null ? { durationInSeconds: audioMs / 1000 } : {}),
              ...(usage != null ? { usage } : {}),
            });
            controller.close();
            cleanup();
          };
          const send = (socket: WebSocketLike, data: string | Uint8Array) => {
            socket.send(data);
            lastSentAt = Date.now();
          };

          const sendAudio = async (socket: WebSocketLike) => {
            reader = options.audio.getReader();
            const startedAt = now();
            let sentBytes = 0;
            let carry: Uint8Array | undefined;
            try {
              while (!finished) {
                const { done, value } = await reader.read();
                if (done || finished) break;
                const chunk = typeof value === 'string' ? convertBase64ToUint8Array(value) : value;
                const bytes = carry ? concat(carry, chunk) : chunk;
                const even = bytes.byteLength - (bytes.byteLength % 2);
                carry = even < bytes.byteLength ? bytes.subarray(even) : undefined;
                for (let offset = 0; offset < even && !finished; offset += FRAME_BYTES) {
                  const frame = bytes.subarray(offset, Math.min(offset + FRAME_BYTES, even));
                  const lead = sentBytes / BYTES_PER_SECOND - (now() - startedAt) / 1000;
                  if (lead > MAX_LEAD_SECONDS) await sleep((lead - MAX_LEAD_SECONDS) * 1000);
                  if (finished) break;
                  send(socket, frame);
                  sentBytes += frame.byteLength;
                  await waitForWebSocketBufferDrain(socket, { abortSignal: options.abortSignal });
                }
              }
            } finally {
              reader.releaseLock();
              reader = undefined;
            }
            if (!finished) send(socket, JSON.stringify({ type: 'finish' }));
          };

          connection = connectToWebSocket({
            url,
            headers,
            webSocket,
            abortSignal: options.abortSignal,
            onAbort: fail,
            onProcessingError: fail,
            onOpen(socket) {
              openSocket = socket;
              send(socket, JSON.stringify(start));
              readyTimer = setTimeout(
                () => fail(new Error('AirCaps AI Live-1 did not become ready in time.')),
                READY_TIMEOUT_MS,
              );
            },
            async onMessageText(raw) {
              if (finished) return;
              const parsed = await safeParseJSON({ text: raw, schema: liveEventSchema });
              if (!parsed.success) throw parsed.error;
              if (options.includeRawChunks) controller.enqueue({ type: 'raw', rawValue: parsed.rawValue });
              const event = parsed.value;
              const socket = openSocket;
              switch (event.type) {
                case 'ready': {
                  if (ready || socket == null) return;
                  ready = true;
                  clearTimeout(readyTimer);
                  controller.enqueue({ type: 'stream-start', warnings });
                  controller.enqueue({ type: 'response-metadata', timestamp, modelId, body: parsed.rawValue });
                  ping = setInterval(() => {
                    if (finished || socket.readyState !== 1 || Date.now() - lastSentAt < PING_INTERVAL_MS) return;
                    try {
                      send(socket, JSON.stringify({ type: 'ping' }));
                    } catch (error) {
                      fail(error);
                    }
                  }, PING_INTERVAL_MS / 4);
                  void sendAudio(socket).catch(fail);
                  return;
                }
                case 'transcript': {
                  text = event.text ?? text;
                  const pending = text.slice(finalLength).replace(LEADING_PUNCTUATION, '').trim();
                  if (event.is_final) {
                    finalLength = text.length;
                    lastPartial = '';
                    if (!pending) return;
                    controller.enqueue({
                      type: 'transcript-final',
                      id: String(segment++),
                      text: pending,
                      providerMetadata: {
                        aircaps: {
                          endOfTurn: event.end_of_turn === true,
                          reason: event.reason ?? 'manual',
                          ...(event.end_of_turn_confidence != null
                            ? { endOfTurnConfidence: event.end_of_turn_confidence }
                            : {}),
                        },
                      },
                    });
                  } else if (pending && pending !== lastPartial) {
                    lastPartial = pending;
                    controller.enqueue({ type: 'transcript-partial', id: String(segment), text: pending });
                  }
                  return;
                }
                case 'finished':
                  audioMs = event.audio_ms ?? undefined;
                  usage = {
                    ...(event.audio_ms != null ? { audioMs: event.audio_ms } : {}),
                    ...(event.billed_ms != null ? { billedMs: event.billed_ms } : {}),
                  };
                  finish();
                  return;
                case 'error':
                  fail(new Error(`AirCaps AI Live-1 error ${event.code ?? ''}: ${event.message ?? ''}`.trim()));
                  return;
                default:
                  return; // provider_status, pong, configured, session_limit
              }
            },
            onSocketError: () => fail(new Error('AirCaps AI Live-1 WebSocket error.')),
            onClose({ code, reason }) {
              if (!finished) {
                fail(
                  new Error(
                    `AirCaps AI Live-1 connection closed before the session finished${code != null ? ` (${code})` : ''}${reason ? `: ${reason}` : '.'}`,
                  ),
                );
              }
            },
          });
        },
        cancel() {
          if (finished) return;
          finished = true;
          cleanup();
        },
      }),
    };
  }

  /**
   * Where and how to open the session. With a WebSocket that sends headers, the API key on the nearest
   * server (looked up per session), or on the main address when the session has key terms, which not
   * every server takes. Otherwise a short-lived client token on the main address.
   */
  private async connection(language: string, keyterms: boolean, options: StreamOptions) {
    const headers = combineHeaders(await resolve(this.config.headers), options.headers);
    const main = toWebSocketUrl(this.config.url({ path: '/realtime', modelId: this.modelId }));
    if (this.config.webSocket != null && keyterms) {
      return { url: main, headers: { authorization: headers.authorization } };
    }
    if (this.config.webSocket != null) {
      const lookup = new URL(this.config.url({ path: '/realtime/endpoint', modelId: this.modelId }));
      lookup.searchParams.set('model', this.modelId);
      lookup.searchParams.set('language', language);
      const { value } = await getFromApi({
        url: lookup.toString(),
        headers,
        validateUrl: false,
        failedResponseHandler: aircapsFailedResponseHandler,
        successfulResponseHandler: createJsonResponseHandler(z.object({ websocket_url: z.string() })),
        abortSignal: options.abortSignal,
        fetch: this.config.fetch,
      });
      return { url: new URL(value.websocket_url), headers: { authorization: headers.authorization } };
    }
    const { value } = await postJsonToApi({
      url: this.config.url({ path: '/realtime/token', modelId: this.modelId }),
      headers,
      body: { expires_in: 60 },
      failedResponseHandler: aircapsFailedResponseHandler,
      successfulResponseHandler: createJsonResponseHandler(z.object({ token: z.string() })),
      abortSignal: options.abortSignal,
      fetch: this.config.fetch,
    });
    main.searchParams.set('token', value.token);
    return { url: main, headers: undefined };
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

const liveEventSchema = z.object({
  type: z.string(),
  text: z.string().nullish(),
  is_final: z.boolean().nullish(),
  // a boolean on transcripts; the session's end-of-turn settings on `ready`
  end_of_turn: z.unknown().optional(),
  reason: z.string().nullish(),
  end_of_turn_confidence: z.number().nullish(),
  audio_ms: z.number().nullish(),
  billed_ms: z.number().nullish(),
  code: z.string().nullish(),
  message: z.string().nullish(),
});
