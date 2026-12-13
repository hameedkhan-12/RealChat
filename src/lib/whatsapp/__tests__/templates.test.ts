import { describe, expect, it } from 'vitest'
import { buildTemplateSend, templateNeeds } from '@/lib/whatsapp/templates'

const visit = {
  name: 'visit_reminder',
  language: 'en_US',
  components: [
    { type: 'HEADER', format: 'TEXT', text: 'Visit for {{1}}' },
    { type: 'BODY', text: 'Hi {{1}}, your visit to {{2}} is on {{3}}.' },
    { type: 'FOOTER', text: 'Reply STOP to opt out' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Confirm' },
        { type: 'URL', text: 'Directions', url: 'https://maps.example.com/{{1}}' },
      ],
    },
  ],
}

describe('templateNeeds', () => {
  it('lists header, body and button variables', () => {
    expect(templateNeeds(visit)).toEqual({
      header: { kind: 'text', variables: ['1'] },
      body: ['1', '2', '3'],
      buttons: [{ index: 1, type: 'URL' }],
    })
    expect(templateNeeds({ components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'New units' }] })).toEqual({
      header: { kind: 'media', format: 'IMAGE' },
      body: [],
      buttons: [],
    })
    expect(templateNeeds({ components: null })).toEqual({ header: { kind: 'none' }, body: [], buttons: [] })
  })
})

describe('buildTemplateSend', () => {
  it('builds positional components in numeric order and a readable rendering', () => {
    const built = buildTemplateSend(visit, {
      header: { text: 'Sea Breeze' },
      body: { '3': 'Saturday 11:00', '1': 'Sara', '2': 'Sea Breeze' },
      buttons: { '1': 'site-42' },
    })
    expect(built).toEqual({
      ok: true,
      components: [
        { type: 'header', parameters: [{ type: 'text', text: 'Sea Breeze' }] },
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Sara' },
            { type: 'text', text: 'Sea Breeze' },
            { type: 'text', text: 'Saturday 11:00' },
          ],
        },
        { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'site-42' }] },
      ],
      text: 'Visit for Sea Breeze\nHi Sara, your visit to Sea Breeze is on Saturday 11:00.\nReply STOP to opt out\n[Confirm] [Directions]',
    })
  })

  it('names parameters for NAMED templates', () => {
    const built = buildTemplateSend(
      {
        name: 'welcome',
        language: 'en',
        parameterFormat: 'NAMED',
        components: [{ type: 'BODY', text: 'Welcome {{first_name}} to {{project}}' }],
      },
      { body: { first_name: 'Ali', project: 'Palm Court' } }
    )
    expect(built).toMatchObject({
      ok: true,
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Ali', parameter_name: 'first_name' },
            { type: 'text', text: 'Palm Court', parameter_name: 'project' },
          ],
        },
      ],
      text: 'Welcome Ali to Palm Court',
    })
  })

  it('needs an https link for media headers and a code for copy-code buttons', () => {
    const promo = {
      name: 'promo',
      language: 'en',
      components: [
        { type: 'HEADER', format: 'DOCUMENT' },
        { type: 'BODY', text: 'Brochure attached' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', text: 'Copy code' }] },
      ],
    }
    expect(buildTemplateSend(promo, {})).toEqual({
      ok: false,
      error: 'TEMPLATE_PARAMS_MISSING',
      missing: ['header', 'buttons.0'],
    })
    expect(buildTemplateSend(promo, { header: { mediaLink: 'http://x.example.com/a.pdf' }, buttons: { '0': 'SAVE10' } })).toEqual({
      ok: false,
      error: 'MEDIA_LINK_NOT_HTTPS',
    })
    expect(
      buildTemplateSend(promo, {
        header: { mediaLink: 'https://cdn.example.com/b.pdf', filename: 'brochure.pdf' },
        buttons: { '0': 'SAVE10' },
      })
    ).toMatchObject({
      ok: true,
      components: [
        { type: 'header', parameters: [{ type: 'document', document: { link: 'https://cdn.example.com/b.pdf', filename: 'brochure.pdf' } }] },
        { type: 'button', sub_type: 'copy_code', index: '0', parameters: [{ type: 'coupon_code', coupon_code: 'SAVE10' }] },
      ],
      text: '[Document]\nBrochure attached\n[Copy code]',
    })
  })

  it('reports every missing body variable and refuses location headers', () => {
    expect(buildTemplateSend(visit, { header: { text: 'x' }, body: { '1': 'Sara' }, buttons: { '1': 'a' } })).toMatchObject({
      ok: false,
      missing: ['body.2', 'body.3'],
    })
    expect(
      buildTemplateSend({ name: 'loc', language: 'en', components: [{ type: 'HEADER', format: 'LOCATION' }] }, {})
    ).toEqual({ ok: false, error: 'TEMPLATE_HEADER_UNSUPPORTED' })
  })
})
