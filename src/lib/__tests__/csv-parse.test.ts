import { describe, it, expect } from 'vitest'
import { parseCsv, csvRecords } from '@/lib/csv'

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, commas and newlines in cells, CRLF and a BOM', () => {
    const text = '﻿name,description\r\n"Skyline, Heights","2 bed\nand ""3"" bed"\r\n\r\nPlain,ok\n'
    expect(parseCsv(text)).toEqual([
      ['name', 'description'],
      ['Skyline, Heights', '2 bed\nand "3" bed'],
      ['Plain', 'ok'],
    ])
  })

  it('keeps a last row without a newline and Urdu text', () => {
    expect(parseCsv('a,b\nسکائی لائن,')).toEqual([['a', 'b'], ['سکائی لائن', '']])
  })

  it('normalises headers into keys', () => {
    expect(csvRecords('Name, Price From \nX,1 crore').records).toEqual([{ name: 'X', price_from: '1 crore' }])
  })
})
