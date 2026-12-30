import { z } from 'zod'

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\x00-\x1F\x7f]+$/)
const rule = z
  .strictObject({
    id,
    enabled: z.boolean(),
    field: z.enum(['from', 'subject', 'to']),
    contains: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\x00-\x1F\x7f]+$/),
    folder: z.union([z.literal('archive'), z.string().regex(/^custom-[a-f0-9]{24}$/)]).optional(),
    tag: id.optional(),
    cursor: z.string().regex(/^[1-9]\d{0,9}:[1-9]\d{0,9}$/),
  })
  .refine((value) => !!(value.tag || value.folder))

export const rulesSchema = z
  .array(rule)
  .max(50)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length)
