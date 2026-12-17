// Live-1 check against the AirCaps AI API. Run: AIRCAPS_API_KEY=... node live-check-live1.mjs <16 kHz mono 16-bit .wav>
import { readFileSync } from 'node:fs';
import { streamTranscription } from 'ai';
import WebSocket from 'ws';
import { createAirCaps } from './dist/index.js';

const wav = readFileSync(process.argv[2]);
const view = new DataView(wav.buffer, wav.byteOffset);
if (wav.toString('ascii', 0, 4) !== 'RIFF' || view.getUint16(22, true) !== 1 || view.getUint32(24, true) !== 16000) {
  throw new Error('need a 16 kHz mono WAV');
}
const pcm = new Uint8Array(wav.subarray(44));

// Hands all the audio over at once, in 100 ms chunks: the provider paces it to real time.
const audio = () =>
  new ReadableStream({
    start(c) {
      for (let i = 0; i < pcm.length; i += 3200) c.enqueue(pcm.subarray(i, i + 3200));
      c.close();
    },
  });

for (const [mode, provider, aircapsOptions] of [
  ['client token, global WebSocket, key terms', createAirCaps(), { keyterms: ['AirCaps'] }],
  ['ws package, key terms (main address)', createAirCaps({ webSocket: WebSocket }), { keyterms: ['AirCaps'] }],
  ['ws package, nearest server', createAirCaps({ webSocket: WebSocket }), {}],
]) {
  const t0 = Date.now();
  const result = streamTranscription({
    model: provider.transcription('aircaps-live-1'),
    audio: audio(),
    inputAudioFormat: { type: 'audio/pcm', rate: 16000 },
    providerOptions: { aircaps: aircapsOptions },
  });
  let partials = 0;
  for await (const part of result.fullStream) {
    if (part.type === 'transcript-partial') partials++;
    if (part.type === 'transcript-final') {
      console.log(`  final ${part.id} at ${((Date.now() - t0) / 1000).toFixed(1)} s: ${part.text}`, JSON.stringify(part.providerMetadata?.aircaps));
    }
    if (part.type === 'error') console.log('  error:', String(part.error));
  }
  console.log(`${mode}: ${partials} partials; text "${await result.text}"; duration ${await result.durationInSeconds} s; took ${((Date.now() - t0) / 1000).toFixed(1)} s for ${(pcm.length / 32000).toFixed(1)} s of audio`);
}
