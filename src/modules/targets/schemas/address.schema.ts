import { z } from 'zod';

/**
 * Where an address of the target comes from: a ready URL, or a command of the target that prints it. The command runs
 * without a shell in the repository of the target; the first group of `pattern` is `host:port`
 */
export const addressSchema = z.union([
  z.object({ url: z.url() }).strict(),
  z
    .object({
      command: z.array(z.string().min(1)).min(1),
      pattern: z
        .string()
        .min(1)
        .refine(pattern => new RegExp(pattern).source.includes('('), 'pattern needs a group for host:port'),
      scheme: z.enum(['http', 'https']).default('http')
    })
    .strict()
]);

export type IAddress = z.infer<typeof addressSchema>;
