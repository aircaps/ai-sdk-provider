import { z } from 'zod/v4';

export const aircapsLiveTranscriptionModelOptions = z.object({
  /**
   * Language of the audio: `en` (the default), `es`, `fr`, `de`, `pt`, `hi`,
   * `ja`, `ko` or `zh`, or `auto` to recognize it, including speakers who
   * switch languages mid-sentence.
   */
  language: z.string().optional(),
  /**
   * Words or phrases to recognize, such as names and product terms.
   * English sessions only. Up to 60.
   */
  keyterms: z.array(z.string()).optional(),
  /**
   * Writes numbers, money, dates and times in their written forms.
   * Experimental, English sessions only.
   */
  smartFormat: z.boolean().optional(),
  /**
   * Leaves background voices (a television, people nearby) out of the
   * transcript. On by default; turn it off for meetings or shared microphones.
   */
  backgroundSuppression: z.boolean().optional(),
  /**
   * Lets the model end each turn and send its final transcript. On by default.
   * Turned off, finals arrive only when the audio ends.
   */
  endOfTurn: z.boolean().optional(),
  /**
   * How the model trades speed for certainty when it ends a turn.
   */
  endOfTurnMode: z.enum(['min_latency', 'balanced', 'max_accuracy']).optional(),
  /** 0.2 to 0.9: how sure the model must be that the turn is complete. */
  endOfTurnThreshold: z.number().optional(),
  /** 0 to 1000: the shortest pause that can end a turn. */
  minTurnSilenceMs: z.number().int().optional(),
  /** 0, or 500 to 5000: the pause that always ends a turn. */
  maxTurnSilenceMs: z.number().int().optional(),
  /** 0.3 to 0.9: how sure the voice detector must be that it hears speech. */
  vadThreshold: z.number().optional(),
});

export type AirCapsLiveTranscriptionModelOptions = z.infer<typeof aircapsLiveTranscriptionModelOptions>;
