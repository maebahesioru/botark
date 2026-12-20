import { describe, expect, it } from 'vitest'
import { ideaCardExecuteFailure, parseIdeaCards } from './IdeaCardsSection'

describe('parseIdeaCards', () => {
  it('parses an array payload and trims fields', () => {
    const cards = parseIdeaCards([
      { id: 'c1', title: 'Plan my week', subtitle: 'Organize tasks' },
      { idea_card_id: 'c2', name: 'Research X' }
    ])
    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ id: 'c1', title: 'Plan my week', subtitle: 'Organize tasks' })
    expect(cards[1].id).toBe('c2')
  })

  it('parses wrapped shapes and ignores invalid rows', () => {
    expect(parseIdeaCards({ cards: [{ id: 'a', title: 'A' }, { title: 'no id' }] })).toEqual([{ id: 'a', title: 'A' }])
    expect(parseIdeaCards({ ideas: [{ id: 'b', headline: 'B' }] })[0].title).toBe('B')
    expect(parseIdeaCards({ items: [] })).toEqual([])
    expect(parseIdeaCards(null)).toEqual([])
  })

  it('drops fields that are not part of the card model', () => {
    const cards = parseIdeaCards([{ id: 'c1', title: 'Card', prompt: 'Unused prompt', extra: true }])
    expect(cards).toEqual([{ id: 'c1', title: 'Card' }])
  })
})

describe('ideaCardExecuteFailure', () => {
  it('treats ok/success false and error fields as failures', () => {
    expect(ideaCardExecuteFailure({ ok: true, result: {} })).toBeUndefined()
    expect(ideaCardExecuteFailure({ success: true })).toBeUndefined()
    expect(ideaCardExecuteFailure(null)).toBeUndefined()
    expect(ideaCardExecuteFailure({ ok: false })).toBe('')
    expect(ideaCardExecuteFailure({ success: false })).toBe('')
    expect(ideaCardExecuteFailure({ success: false, error: 'Quota exceeded' })).toBe('Quota exceeded')
    expect(ideaCardExecuteFailure({ error: { message: 'Blocked' } })).toBe('Blocked')
    expect(ideaCardExecuteFailure({ error: 'Denied', success: true })).toBe('Denied')
    expect(ideaCardExecuteFailure({ ok: true, result: { success: false, error: 'Nested' } })).toBe('Nested')
  })
})
