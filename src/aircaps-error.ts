import { createJsonErrorResponseHandler } from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';

export const aircapsErrorDataSchema = z.object({
  error: z.object({
    message: z.string(),
    code: z.string().nullish(),
    type: z.string().nullish(),
  }),
});

export type AirCapsErrorData = z.infer<typeof aircapsErrorDataSchema>;

export const aircapsFailedResponseHandler = createJsonErrorResponseHandler({
  errorSchema: aircapsErrorDataSchema,
  errorToMessage: data => data.error.message,
});
