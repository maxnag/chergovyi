import { z } from 'zod';

/**
 * A part of the target its health endpoint does not tell about: it works while the command ends with code 0 and its
 * output matches `pattern`. The command runs without a shell in the repository of the target. A part named as one of
 * the `checks` of the health endpoint is the same part: it is down when either says so
 */
export const partSchema = z
  .object({
    name: z.string().min(1),
    command: z.array(z.string().min(1)).min(1),
    pattern: z
      .string()
      .min(1)
      .refine(pattern => {
        try {
          return Boolean(new RegExp(pattern, 'm'));
        } catch {
          return false;
        }
      }, 'pattern is not a regular expression')
  })
  .strict();

export type IPart = z.infer<typeof partSchema>;
