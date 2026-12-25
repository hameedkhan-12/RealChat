import { describe, expect, it } from 'vitest'
import { ApprovalInputSchema, isProjectToken, issuedLabel } from '@/lib/project-approvals'

describe('approval input', () => {
  it('keeps what was given and turns empty optional fields into null', () => {
    expect(
      ApprovalInputSchema.parse({ title: ' NOC ', authority: 'LDA', reference: '', issuedOn: '2025-03-31', documentUrl: '', verifyUrl: 'https://lda.gop.pk/schemes' }),
    ).toEqual({ title: 'NOC', authority: 'LDA', reference: null, issuedOn: '2025-03-31', documentUrl: null, verifyUrl: 'https://lda.gop.pk/schemes' })
    expect(ApprovalInputSchema.parse({ title: 'NOC', authority: 'RDA' })).toMatchObject({ reference: null, verifyUrl: null })
  })

  it('refuses links that are not https and dates in other shapes', () => {
    expect(ApprovalInputSchema.safeParse({ title: 'NOC', authority: 'LDA', verifyUrl: 'http://example.com' }).success).toBe(false)
    expect(ApprovalInputSchema.safeParse({ title: 'NOC', authority: 'LDA', documentUrl: 'javascript:alert(1)' }).success).toBe(false)
    expect(ApprovalInputSchema.safeParse({ title: 'NOC', authority: 'LDA', issuedOn: '31/03/2025' }).success).toBe(false)
    expect(ApprovalInputSchema.safeParse({ title: 'N', authority: 'LDA' }).success).toBe(false)
  })

  it('labels dates without shifting the day and checks page tokens', () => {
    expect(issuedLabel('2025-03-31')).toBe('31 March 2025')
    expect(isProjectToken('a'.repeat(22))).toBe(true)
    expect(isProjectToken('../etc/passwd')).toBe(false)
  })
})
