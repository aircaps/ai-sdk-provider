import { z } from 'zod/v4';

export type AirCapsTranscriptionModelId = 'a5s-async-v1' | 'aircaps-live-1' | (string & {});

export const aircapsTranscriptionModelOptions = z.object({
  /**
   * Language of the audio: `en` (the default), `es`, `fr`, `de`, `pt`, `hi`,
   * `ja`, `ko` or `zh`, with or without a region such as `en-GB`.
   * A5S Async v1 has no automatic language detection.
   */
  language: z.string().optional(),
  /**
   * Adds a speaker to every segment and word. Speakers are returned in
   * `providerMetadata.aircaps`.
   */
  diarize: z.boolean().optional(),
  /**
   * Words or phrases to recognize, such as names and product terms.
   * English only.
   */
  keyterms: z.array(z.string()).optional(),
  /**
   * Writes numbers, money, percentages, dates and times in their written forms.
   */
  smartFormat: z.boolean().optional(),
  /**
   * For recordings with many active speakers.
   */
  largeMeeting: z.boolean().optional(),
  /**
   * More accurate word timestamps, billed as an add-on.
   */
  accurateTimestamping: z.boolean().optional(),
});

export type AirCapsTranscriptionModelOptions = z.infer<typeof aircapsTranscriptionModelOptions>;
