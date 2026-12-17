import {
  APICallError,
  InvalidArgumentError,
  type JSONObject,
  type SharedV4Warning,
  type TranscriptionModelV4,
} from '@ai-sdk/provider';
import {
  combineHeaders,
  convertBase64ToUint8Array,
  createJsonResponseHandler,
  mediaTypeToExtension,
  parseProviderOptions,
  postFormDataToApi,
  resolve,
  serializeModelOptions,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';
import type { AirCapsConfig } from './aircaps-config';
import { aircapsFailedResponseHandler } from './aircaps-error';
import {
  aircapsTranscriptionModelOptions,
  type AirCapsTranscriptionModelId,
} from './aircaps-transcription-model-options';

type CallOptions = Parameters<TranscriptionModelV4['doGenerate']>[0];
type UrlCallOptions = Parameters<NonNullable<TranscriptionModelV4['doGenerateFromUrl']>>[0];
type GenerateOptions = CallOptions | (UrlCallOptions & { mediaType?: undefined });
type GenerateResult = Awaited<ReturnType<TranscriptionModelV4['doGenerate']>>;

export class AirCapsTranscriptionModel implements TranscriptionModelV4 {
  readonly specificationVersion = 'v4';

  get provider(): string {
    return this.config.provider;
  }

  static [WORKFLOW_SERIALIZE](model: AirCapsTranscriptionModel) {
    return serializeModelOptions({ modelId: model.modelId, config: model.config });
  }

  static [WORKFLOW_DESERIALIZE](options: { modelId: AirCapsTranscriptionModelId; config: AirCapsConfig }) {
    return new AirCapsTranscriptionModel(options.modelId, options.config);
  }

  constructor(
    readonly modelId: AirCapsTranscriptionModelId,
    private readonly config: AirCapsConfig,
  ) {}

  async doGenerate(options: CallOptions): Promise<GenerateResult> {
    return this.generate(options);
  }

  async doGenerateFromUrl(options: UrlCallOptions): Promise<GenerateResult | undefined> {
    try {
      return await this.generate(options);
    } catch (error) {
      // AirCaps AI could not download the URL itself: let the SDK download it and upload the audio instead.
      if (
        APICallError.isInstance(error) &&
        error.statusCode === 400 &&
        /"code"\s*:\s*"download_failed"/.test(error.responseBody ?? '')
      ) {
        return undefined;
      }
      throw error;
    }
  }

  private async getArgs({ audio, mediaType, providerOptions, timestampGranularities }: GenerateOptions) {
    const warnings: SharedV4Warning[] = [];
    const options = await parseProviderOptions({
      provider: 'aircaps',
      providerOptions,
      schema: aircapsTranscriptionModelOptions,
    });

    const formData = new FormData();
    formData.append('model', this.modelId);
    formData.append('response_format', 'verbose_json');

    if (audio instanceof URL) {
      if (!['https:', 'http:'].includes(audio.protocol) || audio.username !== '' || audio.password !== '') {
        throw new InvalidArgumentError({
          argument: 'audio',
          message: 'AirCaps AI URL transcription requires an HTTP(S) URL without userinfo.',
        });
      }
      const audioUrl = new URL(audio.href);
      audioUrl.hash = '';
      formData.append('url', audioUrl.href);
    } else {
      const bytes = audio instanceof Uint8Array ? audio : convertBase64ToUint8Array(audio);
      const audioMediaType = mediaType ?? 'audio/wav';
      formData.append(
        'file',
        new File([bytes as Uint8Array<ArrayBuffer>], `audio.${mediaTypeToExtension(audioMediaType)}`, {
          type: audioMediaType,
        }),
      );
    }

    if (timestampGranularities?.includes('word')) {
      formData.append('timestamp_granularities[]', 'word');
    }

    if (options?.language != null) formData.append('language', options.language);
    if (options?.diarize != null) formData.append('diarize', String(options.diarize));
    if (options?.smartFormat != null) formData.append('smart_format', String(options.smartFormat));
    if (options?.largeMeeting != null) formData.append('large_meeting', String(options.largeMeeting));
    if (options?.accurateTimestamping != null) {
      formData.append('accurate_timestamping', String(options.accurateTimestamping));
    }
    for (const term of options?.keyterms ?? []) formData.append('keyterms', term);

    return { formData, warnings };
  }

  private async generate(options: GenerateOptions): Promise<GenerateResult> {
    const currentDate = this.config._internal?.currentDate?.() ?? new Date();
    const { formData, warnings } = await this.getArgs(options);

    const {
      value: response,
      responseHeaders,
      rawValue,
    } = await postFormDataToApi({
      url: this.config.url({ path: '/audio/transcriptions', modelId: this.modelId }),
      headers: combineHeaders(await resolve(this.config.headers), options.headers),
      formData,
      failedResponseHandler: aircapsFailedResponseHandler,
      successfulResponseHandler: createJsonResponseHandler(aircapsTranscriptionResponseSchema),
      abortSignal: options.abortSignal,
      fetch: this.config.fetch,
    });

    return {
      text: response.text,
      segments: (response.segments ?? []).map(segment => ({
        text: segment.text,
        startSecond: segment.start,
        endSecond: segment.end,
      })),
      words: response.words?.map(word => ({
        text: word.word,
        startSecond: word.start,
        endSecond: word.end,
      })),
      language: response.language ?? undefined,
      durationInSeconds: response.duration ?? response.usage?.seconds ?? undefined,
      warnings,
      usage: response.usage ? { type: 'duration', seconds: response.usage.seconds } : undefined,
      response: {
        timestamp: currentDate,
        modelId: this.modelId,
        headers: responseHeaders,
        body: rawValue,
      },
      providerMetadata: speakerMetadata(response),
    };
  }
}

const speakerSchema = {
  speaker: z.number().nullish(),
  speaker_label: z.string().nullish(),
};

const aircapsTranscriptionResponseSchema = z.object({
  text: z.string(),
  language: z.string().nullish(),
  duration: z.number().nullish(),
  segments: z
    .array(z.object({ start: z.number(), end: z.number(), text: z.string(), ...speakerSchema }))
    .nullish(),
  words: z
    .array(z.object({ word: z.string(), start: z.number(), end: z.number(), ...speakerSchema }))
    .nullish(),
  usage: z.object({ seconds: z.number() }).nullish(),
});

type AirCapsTranscriptionResponse = z.infer<typeof aircapsTranscriptionResponseSchema>;

function speakerMetadata(response: AirCapsTranscriptionResponse): Record<string, JSONObject> | undefined {
  const segments = response.segments ?? [];
  if (!segments.some(segment => segment.speaker_label != null)) return undefined;
  const withSpeaker = <T extends { start: number; end: number; speaker?: number | null; speaker_label?: string | null }>(
    item: T,
    text: string,
  ): JSONObject => ({
    text,
    startSecond: item.start,
    endSecond: item.end,
    speaker: item.speaker ?? null,
    speakerLabel: item.speaker_label ?? null,
  });
  return {
    aircaps: {
      segments: segments.map(segment => withSpeaker(segment, segment.text)),
      words: (response.words ?? []).map(word => withSpeaker(word, word.word)),
    },
  };
}
