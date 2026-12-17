import {
  NoSuchModelError,
  type ExtensibleProviderOptions,
  type ProviderV4,
  type TranscriptionModelV4,
  type WithProviderOptions,
} from '@ai-sdk/provider';
import {
  loadApiKey,
  resolveWith,
  withoutTrailingSlash,
  withUserAgentSuffix,
  type FetchFunction,
  type Resolvable,
  type WebSocketConstructor,
} from '@ai-sdk/provider-utils';
import { AirCapsLiveTranscriptionModel } from './aircaps-live-transcription-model';
import type { AirCapsLiveTranscriptionModelOptions } from './aircaps-live-transcription-model-options';
import { AirCapsTranscriptionModel } from './aircaps-transcription-model';
import type {
  AirCapsTranscriptionModelId,
  AirCapsTranscriptionModelOptions,
} from './aircaps-transcription-model-options';
import { VERSION } from './version';

type AirCapsTranscription = WithProviderOptions<
  TranscriptionModelV4,
  { aircaps?: ExtensibleProviderOptions<AirCapsTranscriptionModelOptions & AirCapsLiveTranscriptionModelOptions> }
>;

export interface AirCapsProvider extends ProviderV4 {
  (modelId: AirCapsTranscriptionModelId): { transcription: AirCapsTranscription };

  /**
   * Creates a transcription model, for use with `transcribe` from `ai`.
   */
  transcription(modelId: AirCapsTranscriptionModelId): AirCapsTranscription;

  /**
   * Creates a transcription model, for use with `transcribe` from `ai`.
   */
  transcriptionModel(modelId: AirCapsTranscriptionModelId): AirCapsTranscription;
}

export interface AirCapsProviderSettings {
  /**
   * AirCaps AI API key. Defaults to the `AIRCAPS_API_KEY` environment variable.
   */
  apiKey?: Resolvable<string>;

  /**
   * Base URL of the AirCaps AI API. Defaults to `https://api.aircaps.com/v1`.
   */
  baseURL?: string;

  /**
   * Extra headers to send with every request.
   */
  headers?: Record<string, string>;

  /**
   * Custom fetch implementation, for example to intercept requests in tests.
   */
  fetch?: FetchFunction;

  /**
   * WebSocket implementation for Live-1. Pass one that sends handshake headers, such as `WebSocket` from
   * the `ws` package, to connect to the nearest Live-1 server with your API key. Without it, Live-1 uses the
   * global `WebSocket` and a short-lived client token.
   */
  webSocket?: WebSocketConstructor;
}

const LIVE_MODELS = new Set(['aircaps-live-1']);

/**
 * Creates an AirCaps AI provider instance.
 */
export function createAirCaps(options: AirCapsProviderSettings = {}): AirCapsProvider {
  const baseURL = withoutTrailingSlash(options.baseURL) ?? 'https://api.aircaps.com/v1';

  const getHeaders = () =>
    resolveWith(options.apiKey, apiKey =>
      withUserAgentSuffix(
        {
          authorization: `Bearer ${loadApiKey({
            apiKey,
            environmentVariableName: 'AIRCAPS_API_KEY',
            description: 'AirCaps AI',
          })}`,
          ...options.headers,
        },
        `aircaps-ai-sdk-provider/${VERSION}`,
      ),
    );

  const config = {
    provider: 'aircaps.transcription',
    url: ({ path }: { path: string }) => `${baseURL}${path}`,
    headers: getHeaders,
    fetch: options.fetch,
    webSocket: options.webSocket,
  };

  const createTranscriptionModel = (modelId: AirCapsTranscriptionModelId) =>
    LIVE_MODELS.has(modelId)
      ? new AirCapsLiveTranscriptionModel(modelId, config)
      : new AirCapsTranscriptionModel(modelId, config);

  const provider = function (modelId: AirCapsTranscriptionModelId) {
    return { transcription: createTranscriptionModel(modelId) };
  };

  provider.specificationVersion = 'v4' as const;
  provider.transcription = createTranscriptionModel;
  provider.transcriptionModel = createTranscriptionModel;

  provider.languageModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'languageModel',
      message: 'AirCaps AI does not provide language models',
    });
  };
  provider.embeddingModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'embeddingModel',
      message: 'AirCaps AI does not provide embedding models',
    });
  };
  provider.imageModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'imageModel',
      message: 'AirCaps AI does not provide image models',
    });
  };

  return provider as AirCapsProvider;
}

/**
 * Default AirCaps AI provider instance. Reads the key from `AIRCAPS_API_KEY`.
 */
export const aircaps = createAirCaps();
