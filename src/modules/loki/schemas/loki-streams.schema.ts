import { z } from 'zod';

/**
 * Answer of `query_range` for a log query: streams of labels with their lines `[nanoseconds, text]`. Structured
 * metadata comes merged into the labels of a stream
 */
export const lokiStreamsSchema = z.object({
  status: z.literal('success'),
  data: z.object({
    resultType: z.literal('streams'),
    result: z.array(
      z.object({
        stream: z.record(z.string(), z.string()),
        values: z.array(z.tuple([z.string().regex(/^\d+$/), z.string()]))
      })
    )
  })
});

export type ILokiStreams = z.infer<typeof lokiStreamsSchema>;
