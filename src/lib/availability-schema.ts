import { z } from 'zod'
import { IanaTimezoneSchema } from '@/lib/validation'
import {
  MAX_EXCEPTIONS_PER_REQUEST,
  MAX_INTERVALS_PER_DAY,
  MINUTES_IN_DAY,
  intervalProblems,
  parseYmd,
} from '@/lib/availability'

const IntervalSchema = z.object({
  startMinute: z.number().int().min(0).max(MINUTES_IN_DAY),
  endMinute: z.number().int().min(0).max(MINUTES_IN_DAY),
})

/**
 * Deliberately wider than the options the UI offers, so domains configured before this
 * editor existed (or via seed/SQL) can still be saved without being forced to change.
 */
export const BookingSettingsSchema = z.object({
  slotMinutes: z.number().int().min(5).max(240).refine((v) => v % 5 === 0, 'MUST_BE_MULTIPLE_OF_5'),
  bufferMinutes: z.number().int().min(0).max(120).refine((v) => v % 5 === 0, 'MUST_BE_MULTIPLE_OF_5'),
  minNoticeHours: z.number().int().min(0).max(720),
  maxDaysAhead: z.number().int().min(1).max(365),
  timezone: IanaTimezoneSchema,
  // Optional so a save from an older screen keeps working.
  videoVisitsEnabled: z.boolean().default(false),
  videoMeetingUrl: z
    .string()
    .trim()
    .max(500)
    .url()
    .refine((v) => /^https:\/\//i.test(v), 'HTTPS_ONLY')
    .nullable()
    .or(z.literal('').transform(() => null))
    .default(null),
})

export const SaveAvailabilitySchema = z
  .object({
    settings: BookingSettingsSchema,
    days: z
      .array(
        z.object({
          weekday: z.number().int().min(0).max(6),
          intervals: z.array(IntervalSchema).max(MAX_INTERVALS_PER_DAY),
        })
      )
      .max(7),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>()
    value.days.forEach((day, index) => {
      if (seen.has(day.weekday)) {
        ctx.addIssue({ code: 'custom', path: ['days', index, 'weekday'], message: 'DUPLICATE_WEEKDAY' })
      }
      seen.add(day.weekday)
      const problems = intervalProblems(day.intervals)
      problems.forEach((problem, i) => {
        if (problem) ctx.addIssue({ code: 'custom', path: ['days', index, 'intervals', i], message: problem })
      })
    })
  })

export type SaveAvailabilityInput = z.infer<typeof SaveAvailabilitySchema>

export const ExceptionDatesSchema = z
  .array(
    z
      .string()
      .refine((s) => parseYmd(s) !== null, 'INVALID_DATE')
  )
  .min(1)
  .max(MAX_EXCEPTIONS_PER_REQUEST)
