// Live check against the AirCaps AI API. Run: AIRCAPS_API_KEY=... node live-check.mjs <meeting.wav>
import { readFileSync } from 'node:fs';
import { transcribe } from 'ai';
import { aircaps, createAirCaps } from './dist/index.js';

const audio = readFileSync(process.argv[2]);

const a = await transcribe({
  model: aircaps.transcription('a5s-async-v1'),
  audio,
  timestampGranularities: ['word'],
  providerOptions: { aircaps: { diarize: true, keyterms: ['AirCaps'] } },
});
console.log('1 file:', JSON.stringify({ text: a.text, language: a.language, durationInSeconds: a.durationInSeconds, segments: a.segments.length, words: a.words?.length }));
for (const s of a.providerMetadata?.aircaps?.segments ?? []) console.log('  ', s.speakerLabel, s.startSecond, s.endSecond, s.text);

const b = await transcribe({
  model: aircaps.transcription('a5s-async-v1'),
  audio: new URL('https://raw.githubusercontent.com/openai/whisper/main/tests/jfk.flac'),
});
console.log('2 url:', JSON.stringify({ text: b.text, durationInSeconds: b.durationInSeconds }));

try {
  await transcribe({ model: createAirCaps({ apiKey: 'not-a-real-key' }).transcription('a5s-async-v1'), audio });
} catch (e) {
  console.log('3 wrong key:', e.name, e.cause?.statusCode ?? e.statusCode ?? '', String(e.cause?.message ?? e.message).slice(0, 80));
}
