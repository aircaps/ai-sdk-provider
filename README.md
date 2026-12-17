# AirCaps AI provider for the AI SDK

The AirCaps AI provider adds [A5S Async v1](https://aircaps.ai/models/a5s-async) speech-to-text to the [AI SDK](https://ai-sdk.dev). It transcribes recorded audio with speaker labels and word timestamps in nine languages.

## Setup

```bash
npm install @aircaps/ai-sdk-provider ai
```

Create an API key in the [AirCaps AI console](https://console.aircaps.ai/api-keys) and set it as `AIRCAPS_API_KEY`.

## Provider instance

Import the default instance:

```ts
import { aircaps } from '@aircaps/ai-sdk-provider';
```

Or create one with your own settings:

```ts
import { createAirCaps } from '@aircaps/ai-sdk-provider';

const aircaps = createAirCaps({
  apiKey: process.env.AIRCAPS_API_KEY, // the default
  baseURL: 'https://api.aircaps.com/v1', // the default
});
```

`createAirCaps` also accepts `headers` (sent with every request) and `fetch` (a custom fetch implementation).

## Transcription

```ts
import { transcribe } from 'ai';
import { aircaps } from '@aircaps/ai-sdk-provider';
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

for (const segment of result.providerMetadata?.aircaps.segments ?? []) {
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

## Models

| Model | Description |
| --- | --- |
| `a5s-async-v1` | Recorded audio up to 3 hours, with speaker labels and word timestamps. $0.18 per audio hour, with free hours for new accounts. See [pricing](https://aircaps.ai/pricing). |

## Links

- [AirCaps AI documentation](https://aircaps.ai/docs)
- [OpenAI-compatible endpoint used by this provider](https://aircaps.ai/docs/guides/openai-compatibility)
- [AI SDK transcription guide](https://ai-sdk.dev/docs/ai-sdk-core/transcription)

## License

Apache-2.0
