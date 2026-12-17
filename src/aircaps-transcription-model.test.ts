import { readFileSync } from 'node:fs';
import { APICallError, InvalidArgumentError, LoadAPIKeyError } from '@ai-sdk/provider';
import { transcribe } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAirCaps, VERSION } from './index';

const AUDIO = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]);
const VERBOSE = {
  task: 'transcribe',
  language: 'en',
  duration: 10.07,
  text: 'Hi Dana. Sure.',
  segments: [
    { id: 0, start: 0, end: 4.7, text: 'Hi Dana.', speaker: 0, speaker_label: 'speaker_0' },
    { id: 1, start: 5.3, end: 10.04, text: 'Sure.', speaker: 1, speaker_label: 'speaker_1' },
  ],
  words: [
    { word: 'Hi', start: 0, end: 0.38, speaker: 0, speaker_label: 'speaker_0' },
    { word: 'Dana.', start: 0.38, end: 1, speaker: 0, speaker_label: 'speaker_0' },
    { word: 'Sure.', start: 5.3, end: 5.9, speaker: 1, speaker_label: 'speaker_1' },
  ],
  usage: { type: 'duration', seconds: 10.07 },
};

type Sent = { url: string; headers: Headers; form: FormData };

function stubFetch(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), form: init?.body as FormData });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  return { fetch, sent };
}

function model(fetch: typeof globalThis.fetch, baseURL?: string) {
  return createAirCaps({ apiKey: 'test-key', fetch, baseURL }).transcription('a5s-async-v1');
}

afterEach(() => vi.unstubAllEnvs());

describe('AirCaps AI transcription', () => {
  it('uploads the audio as verbose_json and maps segments, language and duration', async () => {
    const { fetch, sent } = stubFetch(200, VERBOSE);

    const result = await model(fetch).doGenerate({ audio: AUDIO, mediaType: 'audio/wav' });

    expect(sent[0].url).toBe('https://api.aircaps.com/v1/audio/transcriptions');
    expect(sent[0].headers.get('authorization')).toBe('Bearer test-key');
    expect(sent[0].headers.get('user-agent')).toContain(`aircaps-ai-sdk-provider/${VERSION}`);
    expect(sent[0].form.get('model')).toBe('a5s-async-v1');
    expect(sent[0].form.get('response_format')).toBe('verbose_json');
    const file = sent[0].form.get('file') as File;
    expect(file.type).toBe('audio/wav');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(AUDIO);
    expect(result.text).toBe(VERBOSE.text);
    expect(result.segments).toEqual([
      { text: 'Hi Dana.', startSecond: 0, endSecond: 4.7 },
      { text: 'Sure.', startSecond: 5.3, endSecond: 10.04 },
    ]);
    expect(result.language).toBe('en');
    expect(result.durationInSeconds).toBe(10.07);
    expect(result.usage).toEqual({ type: 'duration', seconds: 10.07 });
  });

  it('asks for word timings and returns them when word granularity is requested', async () => {
    const { fetch, sent } = stubFetch(200, VERBOSE);

    const result = await model(fetch).doGenerate({
      audio: AUDIO,
      mediaType: 'audio/wav',
      timestampGranularities: ['word'],
    });

    expect(sent[0].form.getAll('timestamp_granularities[]')).toEqual(['word']);
    expect(result.words?.[1]).toEqual({ text: 'Dana.', startSecond: 0.38, endSecond: 1 });
  });

  it('sends AirCaps AI options and returns speakers in provider metadata', async () => {
    const { fetch, sent } = stubFetch(200, VERBOSE);

    const result = await model(fetch).doGenerate({
      audio: AUDIO,
      mediaType: 'audio/mpeg',
      providerOptions: {
        aircaps: { language: 'es', diarize: true, keyterms: ['LiteLLM', 'AirCaps'], smartFormat: true, largeMeeting: true },
      },
    });

    const form = sent[0].form;
    expect(form.get('language')).toBe('es');
    expect(form.get('diarize')).toBe('true');
    expect(form.getAll('keyterms')).toEqual(['LiteLLM', 'AirCaps']);
    expect(form.get('smart_format')).toBe('true');
    expect(form.get('large_meeting')).toBe('true');
    expect((form.get('file') as File).name).toBe('audio.mp3');
    expect(result.providerMetadata?.aircaps.segments).toEqual([
      { text: 'Hi Dana.', startSecond: 0, endSecond: 4.7, speaker: 0, speakerLabel: 'speaker_0' },
      { text: 'Sure.', startSecond: 5.3, endSecond: 10.04, speaker: 1, speakerLabel: 'speaker_1' },
    ]);
  });

  it('leaves provider metadata out when there are no speakers', async () => {
    const { fetch } = stubFetch(200, { text: 'Hi.', segments: [{ start: 0, end: 1, text: 'Hi.' }] });

    const result = await model(fetch).doGenerate({ audio: AUDIO, mediaType: 'audio/wav' });

    expect(result.providerMetadata).toBeUndefined();
  });

  it('sends an audio URL for AirCaps AI to fetch, without its fragment', async () => {
    const { fetch, sent } = stubFetch(200, VERBOSE);

    await model(fetch).doGenerateFromUrl!({ audio: new URL('https://example.com/meeting.mp3#t=10') });

    expect(sent[0].form.get('url')).toBe('https://example.com/meeting.mp3');
    expect(sent[0].form.get('file')).toBeNull();
  });

  it('refuses URLs that are not plain http(s)', async () => {
    const { fetch } = stubFetch(200, VERBOSE);

    await expect(
      model(fetch).doGenerateFromUrl!({ audio: new URL('https://user:pass@example.com/a.mp3') }),
    ).rejects.toThrow(InvalidArgumentError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('hands the download back to the SDK when AirCaps AI cannot fetch the URL', async () => {
    const { fetch } = stubFetch(400, {
      error: { type: 'invalid_request_error', code: 'download_failed', message: 'could not download the audio' },
    });

    await expect(
      model(fetch).doGenerateFromUrl!({ audio: new URL('https://example.com/private.mp3') }),
    ).resolves.toBeUndefined();
  });

  it('reports AirCaps AI errors with their message', async () => {
    const { fetch } = stubFetch(401, {
      error: { type: 'authentication_error', code: 'unauthorized', message: 'invalid API key' },
    });

    const call = model(fetch).doGenerate({ audio: AUDIO, mediaType: 'audio/wav' });

    await expect(call).rejects.toThrow(APICallError);
    await expect(call).rejects.toThrow('invalid API key');
  });

  it('uses AIRCAPS_API_KEY and a custom base URL', async () => {
    vi.stubEnv('AIRCAPS_API_KEY', 'env-key');
    const { fetch, sent } = stubFetch(200, VERBOSE);

    await createAirCaps({ fetch, baseURL: 'https://aircaps.example.test/v1/' })
      .transcription('a5s-async-v1')
      .doGenerate({ audio: AUDIO, mediaType: 'audio/wav' });

    expect(sent[0].url).toBe('https://aircaps.example.test/v1/audio/transcriptions');
    expect(sent[0].headers.get('authorization')).toBe('Bearer env-key');
  });

  it('fails clearly without an API key', async () => {
    vi.stubEnv('AIRCAPS_API_KEY', undefined);
    const { fetch } = stubFetch(200, VERBOSE);

    await expect(
      createAirCaps({ fetch }).transcription('a5s-async-v1').doGenerate({ audio: AUDIO, mediaType: 'audio/wav' }),
    ).rejects.toThrow(LoadAPIKeyError);
  });

  it('works through transcribe() from the ai package', async () => {
    const { fetch } = stubFetch(200, VERBOSE);

    const result = await transcribe({ model: model(fetch), audio: AUDIO });

    expect(result.text).toBe(VERBOSE.text);
    expect(result.durationInSeconds).toBe(10.07);
  });

  it('reports the published package version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });
});
