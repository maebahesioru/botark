import { describe, expect, it } from 'vitest'
import { parseIdeaCards } from './IdeaCardsSection'

describe('parseIdeaCards', () => {
  it('parses an array payload and trims fields', () => {
    const cards = parseIdeaCards([
      { id: 'c1', title: 'Plan my week', subtitle: 'Organize tasks', prompt: 'Make a plan' },
      { idea_card_id: 'c2', name: 'Research X' }
    ])
    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ id: 'c1', title: 'Plan my week', subtitle: 'Organize tasks', prompt: 'Make a plan' })
    expect(cards[1].id).toBe('c2')
  })

  it('parses wrapped shapes and ignores invalid rows', () => {
    expect(parseIdeaCards({ cards: [{ id: 'a', title: 'A' }, { title: 'no id' }] })).toEqual([{ id: 'a', title: 'A' }])
    expect(parseIdeaCards({ ideas: [{ id: 'b', headline: 'B' }] })[0].title).toBe('B')
    expect(parseIdeaCards({ items: [] })).toEqual([])
    expect(parseIdeaCards(null)).toEqual([])
  })
})
