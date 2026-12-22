import { describe, expect, it } from 'vitest'
import { cleanRoomReplyText } from './model'

describe('cleanRoomReplyText', () => {
  it('strips event-ref and Elicitation tags from prose', () => {
    expect(cleanRoomReplyText('Done.<event-ref task_id="t1" event_id="e1" />\n<Elicitation label="x" />Next'))
      .toBe('Done.\nNext')
  })

  it('rewrites an ElicitationsGroup into its message and labels', () => {
    expect(cleanRoomReplyText(
      'Done.<event-ref task_id="t1" event_id="e1" />\n' +
      '<ElicitationsGroup message="Choose one"><Elicitation label="Alpha"/><Elicitation label="Beta"/></ElicitationsGroup>'
    )).toBe('Done.\n\nChoose one\n- Alpha\n- Beta')
  })

  it('drops group tags but keeps body text when the group has no message attribute', () => {
    expect(cleanRoomReplyText('<ElicitationsGroup><Elicitation label="A"/>Body text</ElicitationsGroup>'))
      .toBe('Body text')
  })

  it('collapses runs of blank lines in prose', () => {
    expect(cleanRoomReplyText('a\n\n\n\nb')).toBe('a\n\nb')
  })

  it('keeps an unclosed protocol tag literal instead of eating the text', () => {
    expect(cleanRoomReplyText('start <event-ref task_id="x"')).toBe('start <event-ref task_id="x"')
  })

  it('does not strip tags or collapse blank lines inside fenced code blocks', () => {
    const input = [
      'Before',
      '<event-ref id="1" />',
      '```xml',
      '<event-ref id="2" />',
      '',
      '',
      'keep blank lines',
      '```',
      'After <event-ref id="3" />'
    ].join('\n')
    expect(cleanRoomReplyText(input)).toBe([
      'Before',
      '',
      '```xml',
      '<event-ref id="2" />',
      '',
      '',
      'keep blank lines',
      '```',
      'After'
    ].join('\n'))
  })

  it('keeps tag-like text inside an unclosed fence verbatim to the end', () => {
    const input = 'Intro\n~~~\n<event-ref id="1" />\n\n\nstill code'
    expect(cleanRoomReplyText(input)).toBe(input)
  })

  it('does not strip tags inside inline code spans', () => {
    expect(cleanRoomReplyText('Use `<event-ref />` literally.<event-ref id="9" />'))
      .toBe('Use `<event-ref />` literally.')
  })

  it('cleans a large unclosed ElicitationsGroup tag in linear time (no ReDoS)', () => {
    const input = '<ElicitationsGroup ' + 'message="x" '.repeat(20_000)
    const start = performance.now()
    const cleaned = cleanRoomReplyText(input)
    const elapsed = performance.now() - start
    // The previous regex implementation needed ~15 s for this input.
    expect(elapsed).toBeLessThan(1000)
    expect(cleaned).toBe(input.trim())
  })

  it('cleans repeated unclosed event-ref tags in linear time (no ReDoS)', () => {
    const input = '<event-ref '.repeat(20_000)
    const start = performance.now()
    const cleaned = cleanRoomReplyText(input)
    const elapsed = performance.now() - start
    // The previous regex implementation needed ~9 s for this input.
    expect(elapsed).toBeLessThan(1000)
    expect(cleaned).toBe(input.trim())
  })

  it('does not rescan for a closing group tag whose > is missing (no ReDoS)', () => {
    // Every opening group re-ran an unbounded indexOf('>') search when the
    // only closing tag lacked its '>': 248 KB of this took ~3.3 s.
    const input = '<ElicitationsGroup message="m">'.repeat(8_000) + '</elicitationsgroup'
    const start = performance.now()
    const cleaned = cleanRoomReplyText(input)
    const elapsed = performance.now() - start
    expect(elapsed).toBeLessThan(1000)
    // The opening tags are dropped; the unclosed closing tag stays literal.
    expect(cleaned).toBe('</elicitationsgroup')
  })

  it('does not let a missing closing > swallow prose across newlines', () => {
    // The unbounded indexOf('>') used to jump to the '>' in "a > b" and
    // delete "Afterwards: a >" from the output.
    const input = '<ElicitationsGroup message="Pick"><Elicitation label="A"/></ElicitationsGroup' +
      '\n\nAfterwards: a > b and c < d'
    expect(cleanRoomReplyText(input)).toBe('</ElicitationsGroup\n\nAfterwards: a > b and c < d')
  })

  it('cleans unmatched backtick runs of every length in linear time (no rescan)', () => {
    // "`".repeat(r) + "x" for r = 1..K with no blank line: each distinct
    // run length used to rescan the whole remainder (O(N^1.5); ~2.2 s at
    // 1.28 MB). No run ever matches, so the text passes through unchanged.
    let input = ''
    for (let r = 1; r <= 1_000; r++) input += '`'.repeat(r) + 'x'
    const start = performance.now()
    const cleaned = cleanRoomReplyText(input)
    const elapsed = performance.now() - start
    expect(elapsed).toBeLessThan(1000)
    expect(cleaned).toBe(input)
  })

  it('collapses CRLF blank lines', () => {
    expect(cleanRoomReplyText('a\r\n\r\n\r\nb')).toBe('a\n\nb')
    expect(cleanRoomReplyText('a\r\nb')).toBe('a\nb')
  })
})
