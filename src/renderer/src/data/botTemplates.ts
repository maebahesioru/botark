/**
 * Local starter templates for new bots (Grok Bot "Bot templates"-style gallery).
 * Written for BotHub — not copied from Grok Bot. Muse has no persona/instructions
 * write RPC, so `starter` is stored in the bot's local Notes and shown as a
 * suggested first message; nothing is pushed to the Muse agent automatically.
 */
export interface BotTemplate {
  id: string
  name: string
  emoji: string
  description: string
  /** Suggested first message / working brief. Empty for Blank. */
  starter: string
  /** Simplified-Chinese copy (our own wording). */
  zh?: { name: string; description: string; starter: string }
  /** Japanese copy. */
  ja?: { name: string; description: string; starter: string }
}

export const BLANK_TEMPLATE: BotTemplate = {
  id: 'blank',
  name: '',
  emoji: '🤖',
  description: 'Start from scratch',
  starter: '',
  zh: { name: '', description: '从零开始', starter: '' },
  ja: { name: '', description: '白紙から始める', starter: '' }
}

export const BOT_TEMPLATES: readonly BotTemplate[] = [
  BLANK_TEMPLATE,
  {
    id: 'daily-brief',
    name: 'Daily Brief',
    emoji: '☀️',
    description: 'Morning summary of what matters today',
    starter: 'Each morning, give me a short brief: my schedule, anything urgent, and three priorities for the day.',
    zh: { name: '每日简报', description: '每天早上汇总今天的要事', starter: '每天早上给我一份简短简报：今天的日程、紧急事项，以及当天最重要的三件事。' },
    ja: { name: 'デイリーブリーフ', description: '毎朝、今日の重要事項をまとめて届けます', starter: '毎朝、今日の予定、緊急の連絡事項、今日の優先事項3つを簡潔にまとめてください。' }
  },
  {
    id: 'research',
    name: 'Researcher',
    emoji: '🔎',
    description: 'Digs into a topic and cites sources',
    starter: 'When I give you a topic, research it, compare a few sources, and give me a concise summary with links.',
    zh: { name: '研究助手', description: '深入调研一个主题并注明来源', starter: '我给你一个主题时，请调研、对比几个来源，并给我一份带链接的简明总结。' },
    ja: { name: 'リサーチャー', description: 'テーマを深く調査し、出典を明記します', starter: 'テーマを伝えたら、複数の情報源を調査・比較し、リンク付きの簡潔な要約を作成してください。' }
  },
  {
    id: 'writer',
    name: 'Writing Partner',
    emoji: '✍️',
    description: 'Drafts and polishes posts, emails, notes',
    starter: 'Help me draft and tighten writing. Keep my voice, suggest a clearer structure, and offer one shorter version.',
    zh: { name: '写作搭档', description: '起草和润色帖子、邮件、笔记', starter: '帮我起草和精简文字：保留我的语气，建议更清晰的结构，并给出一个更短的版本。' },
    ja: { name: 'ライティングパートナー', description: '投稿・メール・メモの下書きと推敲を手伝います', starter: '文章の下書きと推敲を手伝ってください。私の文体を保ちつつ、より明確な構成を提案し、短いバージョンも1つ用意してください。' }
  },
  {
    id: 'planner',
    name: 'Trip Planner',
    emoji: '🧳',
    description: 'Itineraries, bookings checklist, packing',
    starter: 'Help me plan trips: build a day-by-day itinerary, a booking checklist, and a packing list.',
    zh: { name: '旅行规划', description: '行程、预订清单与打包清单', starter: '帮我规划旅行：按天安排行程，列出预订清单和打包清单。' },
    ja: { name: '旅行プランナー', description: '旅程表・予約チェックリスト・持ち物リスト', starter: '旅行の計画を手伝ってください。日別の旅程表、予約チェックリスト、持ち物リストを作成してください。' }
  },
  {
    id: 'inbox',
    name: 'Inbox Helper',
    emoji: '📬',
    description: 'Triage messages and draft replies',
    starter: 'Help me triage messages: sort by urgency, summarize threads, and draft replies for me to review before sending.',
    zh: { name: '收件箱助手', description: '分拣消息并起草回复', starter: '帮我分拣消息：按紧急程度排序、总结对话，并起草回复，发送前由我确认。' },
    ja: { name: '受信トレイアシスタント', description: 'メッセージの仕分けと返信案の作成', starter: 'メッセージの仕分けを手伝ってください。緊急度で分類し、スレッドを要約し、送信前に確認できるよう返信案を作成してください。' }
  },
  {
    id: 'coach',
    name: 'Habit Coach',
    emoji: '🌱',
    description: 'Check-ins and gentle accountability',
    starter: 'Be my habit coach: check in on my goals, keep it encouraging, and suggest one small next step.',
    zh: { name: '习惯教练', description: '定期打卡，温和督促', starter: '做我的习惯教练：关注我的目标进展，语气鼓励，并建议一个小的下一步。' },
    ja: { name: '習慣コーチ', description: '定期的な振り返りと無理のない後押し', starter: '私の習慣コーチになってください。目標の進捗を確認し、励ましながら、次の小さな一歩を1つ提案してください。' }
  }
]

/** Template copy in the current UI language. */
export function localizeTemplate(t: BotTemplate, locale: 'zh' | 'en' | 'ja'): BotTemplate {
  if (locale === 'zh' && t.zh) return { ...t, ...t.zh }
  if (locale === 'ja' && t.ja) return { ...t, ...t.ja }
  return t
}
