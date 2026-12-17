# AirCaps AI provider for the AI SDK

The AirCaps AI provider adds speech-to-text to the [AI SDK](https://ai-sdk.dev): [A5S Async v1](https://aircaps.ai/models/a5s-async) for recorded audio, with speaker labels and word timestamps, and [AirCaps AI Live-1](https://aircaps.ai/models/live-1) for live audio in real time. Both transcribe nine languages.

## Setup

```bash
npm install @aircaps-ai/ai-sdk-provider ai
```

Create an API key in the [AirCaps AI console](https://console.aircaps.ai/api-keys) and set it as `AIRCAPS_API_KEY`.

## Provider instance

Import the default instance:

```ts
import { aircaps } from '@aircaps-ai/ai-sdk-provider';
```

Or create one with your own settings:

```ts
import { createAirCaps } from '@aircaps-ai/ai-sdk-provider';

const aircaps = createAirCaps({
  apiKey: process.env.AIRCAPS_API_KEY, // the default
  baseURL: 'https://api.aircaps.com/v1', // the default
});
```

`createAirCaps` also accepts `headers` (sent with every request) and `fetch` (a custom fetch implementation).

## Transcription

```ts
import { transcribe } from 'ai';
import { aircaps } from '@aircaps-ai/ai-sdk-provider';
import { readFile } from 'node:fs/promises';

const result = await transcribe({
  model: aircaps.transcription('a5s-async-v1'),
  audio: await readFile('meeting.mp3'),
});

console.log(result.text);
console.log(result.segments); // [{ text, startSecond, endSecond }, ...]
```

`audio` can also be a `URL`. AirCaps AI then downloads the audio itself. If it cannot, the AI SDK downloads the file and uploads it instead.

### Speakers and word timestamps

```ts
const result = await transcribe({
  model: aircaps.transcription('a5s-async-v1'),
  audio: await readFile('meeting.mp3'),
  timestampGranularities: ['word'],
  providerOptions: {
    aircaps: { diarize: true },
  },
});

type SpeakerSegment = {
  speakerLabel: string;
  startSecond: number;
  endSecond: number;
  text: string;
};
const segments = (result.providerMetadata?.aircaps?.segments ??
  []) as SpeakerSegment[];

for (const segment of segments) {
  console.log(segment.speakerLabel, segment.startSecond, segment.text);
}
```

With `diarize: true`, `providerMetadata.aircaps.segments` and `providerMetadata.aircaps.words` carry each segment's and word's `speaker` (a number) and `speakerLabel` (such as `speaker_0`), numbered in order of first speech.

### Provider options

Pass these in `providerOptions.aircaps`:

| Option | Type | Description |
| --- | --- | --- |
| `language` | `string` | `en` (the default), `es`, `fr`, `de`, `pt`, `hi`, `ja`, `ko` or `zh`, with or without a region such as `en-GB`. There is no automatic language detection. |
| `diarize` | `boolean` | Adds speakers to segments and words. |
| `keyterms` | `string[]` | Words or phrases to recognize, such as names and product terms. English only. |
| `smartFormat` | `boolean` | Writes numbers, money, percentages, dates and times in their written forms. |
| `largeMeeting` | `boolean` | For recordings with many active speakers. |
| `accurateTimestamping` | `boolean` | More accurate word timestamps, [priced as an add-on](https://aircaps.ai/pricing). |

The request waits up to 120 seconds for the transcript. Longer jobs fail with a `timeout` error and are not billed. For long recordings, use the [batch API](https://aircaps.ai/docs/guides/async-transcription) directly.

## Live transcription (AirCaps AI Live-1)

[AirCaps AI Live-1](https://aircaps.ai/models/live-1) transcribes live audio in real time, for voice agents and live captions. Use it with `streamTranscription`:

```ts
import { streamTranscription } from 'ai';
import { aircaps } from '@aircaps-ai/ai-sdk-provider';

const result = streamTranscription({
  model: aircaps.transcription('aircaps-live-1'),
  audio: microphone, // ReadableStream of 16 kHz, mono, 16-bit little-endian PCM
  inputAudioFormat: { type: 'audio/pcm', rate: 16000 },
});

for await (const part of result.fullStream) {
  if (part.type === 'transcript-partial') console.log('…', part.text);
  if (part.type === 'transcript-final') console.log(part.text);
}

console.log(await result.text); // the whole session
```

- **Audio:** 16 kHz, mono, 16-bit little-endian PCM (`audio/pcm` at rate `16000`). The provider sends it in 20 ms frames, paced to real time, so audio read from a file streams at the speed it was recorded.
- **Turns:** Live-1 ends each turn itself and sends its final transcript. `providerMetadata.aircaps.endOfTurn` says whether the model ended the turn, and `reason` says why. Set `endOfTurn: false` to get one final when the audio ends instead.
- **Connection:** by default the provider creates a short-lived client token with your API key and connects with the global `WebSocket`. To connect to the nearest Live-1 server, pass a WebSocket class that sends headers, such as the one from the [`ws`](https://www.npmjs.com/package/ws) package: `createAirCaps({ webSocket: WebSocket })`.

Live-1 options in `providerOptions.aircaps`:

| Option | Type | Description |
| --- | --- | --- |
| `language` | `string` | `en` (the default), `es`, `fr`, `de`, `pt`, `hi`, `ja`, `ko`, `zh`, or `auto` to recognize the language, including speakers who switch mid-sentence. |
| `keyterms` | `string[]` | Up to 60 words or phrases to recognize. English sessions only. |
| `smartFormat` | `boolean` | Written forms for numbers, money, dates and times. Experimental, English only. |
| `backgroundSuppression` | `boolean` | Leaves background voices out. On by default; turn it off for meetings or shared microphones. |
| `endOfTurn` | `boolean` | The model ends turns. On by default. |
| `endOfTurnMode` | `'min_latency' \| 'balanced' \| 'max_accuracy'` | How the model trades speed for certainty. `balanced` by default. |
| `endOfTurnThreshold`, `minTurnSilenceMs`, `maxTurnSilenceMs`, `vadThreshold` | `number` | Fine-tune turn detection. See the [Live-1 guide](https://aircaps.ai/docs/guides/live-1). |

## Models

| Model | Description |
| --- | --- |
| `a5s-async-v1` | Recorded audio up to 3 hours, with speaker labels and word timestamps, through `transcribe`. |
| `aircaps-live-1` | Live audio in real time, with end-of-turn detection, through `streamTranscription`. |

New accounts get free hours. See [pricing](https://aircaps.ai/pricing).

## Links

- [AirCaps AI documentation](https://aircaps.ai/docs)
- [OpenAI-compatible endpoint used by this provider](https://aircaps.ai/docs/guides/openai-compatibility)
- [AI SDK transcription guide](https://ai-sdk.dev/docs/ai-sdk-core/transcription)

## License

Apache-2.0
