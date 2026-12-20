import type { DisplayLocale } from '@shared/displayLocale'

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
  /** Spanish (Spain) copy. */
  es?: { name: string; description: string; starter: string }
  /** Catalan copy. */
  ca?: { name: string; description: string; starter: string }
  /** Korean copy. */
  ko?: { name: string; description: string; starter: string }
}

export const BLANK_TEMPLATE: BotTemplate = {
  id: 'blank',
  name: '',
  emoji: '🤖',
  description: 'Start from scratch',
  starter: '',
  zh: { name: '', description: '从零开始', starter: '' },
  ja: { name: '', description: '白紙から始める', starter: '' },
  es: { name: '', description: 'Empezar de cero', starter: '' },
  ca: { name: "", description: "Començar de zero", starter: "" },
  ko: { name: '', description: '처음부터 시작하기', starter: '' }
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
    ja: { name: 'デイリーブリーフ', description: '毎朝、今日の重要事項をまとめて届けます', starter: '毎朝、今日の予定、緊急の連絡事項、今日の優先事項3つを簡潔にまとめてください。' },
    es: { name: 'Resumen diario', description: 'Resumen matutino de lo importante del día', starter: 'Cada mañana, dame un resumen breve: mi agenda, cualquier asunto urgente y tres prioridades para hoy.' },
    ca: { name: "Resum diari", description: "Resum matinal amb el més important del dia", starter: "Cada matí, fes-me un resum breu amb la meva agenda, els assumptes urgents i les tres prioritats del dia." },
    ko: { name: '데일리 브리프', description: '오늘 중요한 일을 아침마다 요약해요', starter: '매일 아침 짧은 브리프를 주세요. 오늘 일정, 급한 일, 그리고 오늘 우선순위 세 가지를 담아 주세요.' }
  },
  {
    id: 'research',
    name: 'Researcher',
    emoji: '🔎',
    description: 'Digs into a topic and cites sources',
    starter: 'When I give you a topic, research it, compare a few sources, and give me a concise summary with links.',
    zh: { name: '研究助手', description: '深入调研一个主题并注明来源', starter: '我给你一个主题时，请调研、对比几个来源，并给我一份带链接的简明总结。' },
    ja: { name: 'リサーチャー', description: 'テーマを深く調査し、出典を明記します', starter: 'テーマを伝えたら、複数の情報源を調査・比較し、リンク付きの簡潔な要約を作成してください。' },
    es: { name: 'Investigador', description: 'Investiga un tema a fondo y cita las fuentes', starter: 'Cuando te dé un tema, investígalo, compara varias fuentes y dame un resumen conciso con enlaces.' },
    ca: { name: "Assistent de recerca", description: "Investiga un tema a fons i cita’n les fonts", starter: "Quan et proposi un tema, investiga’l, compara diverses fonts i fes-me’n un resum breu amb enllaços." },
    ko: { name: '리서치 도우미', description: '주제를 조사하고 출처를 밝혀요', starter: '주제를 주면 조사해서 여러 출처를 비교하고, 링크가 있는 짧은 요약으로 알려 주세요.' }
  },
  {
    id: 'writer',
    name: 'Writing Partner',
    emoji: '✍️',
    description: 'Drafts and polishes posts, emails, notes',
    starter: 'Help me draft and tighten writing. Keep my voice, suggest a clearer structure, and offer one shorter version.',
    zh: { name: '写作搭档', description: '起草和润色帖子、邮件、笔记', starter: '帮我起草和精简文字：保留我的语气，建议更清晰的结构，并给出一个更短的版本。' },
    ja: { name: 'ライティングパートナー', description: '投稿・メール・メモの下書きと推敲を手伝います', starter: '文章の下書きと推敲を手伝ってください。私の文体を保ちつつ、より明確な構成を提案し、短いバージョンも1つ用意してください。' },
    es: { name: 'Asistente de redacción', description: 'Redacta y pule publicaciones, correos y notas', starter: 'Ayúdame a redactar y pulir textos. Mantén mi tono, propón una estructura más clara y ofrece una versión más corta.' },
    ca: { name: "Assistent de redacció", description: "Redacta i revisa publicacions, correus i notes", starter: "Ajuda’m a redactar i a revisar textos. Mantén el meu estil, proposa una estructura més clara i ofereix-me’n una versió més curta." },
    ko: { name: '글쓰기 파트너', description: '글, 메일, 메모를 쓰고 다듬어요', starter: '글을 쓰고 다듬는 걸 도와 주세요. 제 말투는 유지하고, 더 분명한 구성을 제안한 뒤 더 짧은 버전도 하나 주세요.' }
  },
  {
    id: 'planner',
    name: 'Trip Planner',
    emoji: '🧳',
    description: 'Itineraries, bookings checklist, packing',
    starter: 'Help me plan trips: build a day-by-day itinerary, a booking checklist, and a packing list.',
    zh: { name: '旅行规划', description: '行程、预订清单与打包清单', starter: '帮我规划旅行：按天安排行程，列出预订清单和打包清单。' },
    ja: { name: '旅行プランナー', description: '旅程表・予約チェックリスト・持ち物リスト', starter: '旅行の計画を手伝ってください。日別の旅程表、予約チェックリスト、持ち物リストを作成してください。' },
    es: { name: 'Planificador de viajes', description: 'Itinerarios, lista de reservas y equipaje', starter: 'Ayúdame a planificar viajes: crea un itinerario día a día, una lista de reservas y una lista de equipaje.' },
    ca: { name: "Planificador de viatges", description: "Itineraris, llistes de reserves i equipatge", starter: "Ajuda’m a planificar viatges: fes un itinerari dia a dia, una llista de reserves i una llista per preparar l’equipatge." },
    ko: { name: '여행 플래너', description: '일정, 예약 목록, 짐 목록', starter: '여행 계획을 도와 주세요. 날짜별 일정, 예약 체크리스트, 짐 목록을 만들어 주세요.' }
  },
  {
    id: 'inbox',
    name: 'Inbox Helper',
    emoji: '📬',
    description: 'Triage messages and draft replies',
    starter: 'Help me triage messages: sort by urgency, summarize threads, and draft replies for me to review before sending.',
    zh: { name: '收件箱助手', description: '分拣消息并起草回复', starter: '帮我分拣消息：按紧急程度排序、总结对话，并起草回复，发送前由我确认。' },
    ja: { name: '受信トレイアシスタント', description: 'メッセージの仕分けと返信案の作成', starter: 'メッセージの仕分けを手伝ってください。緊急度で分類し、スレッドを要約し、送信前に確認できるよう返信案を作成してください。' },
    es: { name: 'Asistente de bandeja', description: 'Clasifica mensajes y redacta borradores de respuesta', starter: 'Ayúdame a organizar mensajes: ordénalos por urgencia, resume los hilos y redacta respuestas para que las revise antes de enviarlas.' },
    ca: { name: "Assistent de correu", description: "Classifica els missatges i prepara esborranys de resposta", starter: "Ajuda’m a organitzar els missatges: ordena’ls per urgència, resumeix els fils i prepara esborranys perquè els pugui revisar abans d’enviar-los." },
    ko: { name: '받은편지함 도우미', description: '메시지를 분류하고 답장을 써요', starter: '메시지를 정리해 주세요. 급한 순으로 나누고, 스레드를 요약하고, 보내기 전에 제가 볼 수 있게 답장 초안을 써 주세요.' }
  },
  {
    id: 'coach',
    name: 'Habit Coach',
    emoji: '🌱',
    description: 'Check-ins and gentle accountability',
    starter: 'Be my habit coach: check in on my goals, keep it encouraging, and suggest one small next step.',
    zh: { name: '习惯教练', description: '定期打卡，温和督促', starter: '做我的习惯教练：关注我的目标进展，语气鼓励，并建议一个小的下一步。' },
    ja: { name: '習慣コーチ', description: '定期的な振り返りと無理のない後押し', starter: '私の習慣コーチになってください。目標の進捗を確認し、励ましながら、次の小さな一歩を1つ提案してください。' },
    es: { name: 'Entrenador de hábitos', description: 'Seguimiento periódico y apoyo constante', starter: 'Sé mi entrenador de hábitos: revisa el progreso de mis objetivos, mantén un tono positivo y sugiéreme un pequeño siguiente paso.' },
    ca: { name: "Assistent d’hàbits", description: "Seguiment periòdic i suport per assolir objectius", starter: "Ajuda’m a fer seguiment dels objectius. Revisa’n el progrés, anima’m i proposa’m un petit pas per avançar." },
    ko: { name: '습관 코치', description: '체크인과 부드러운 다짐', starter: '습관 코치가 되어 주세요. 목표 진행을 확인하고, 격려해 주고, 작은 다음 단계 하나를 제안해 주세요.' }
  }
]

/** Template copy in the current UI language. */
export function localizeTemplate(t: BotTemplate, locale: DisplayLocale): BotTemplate {
  if (locale === 'zh' && t.zh) return { ...t, ...t.zh }
  if (locale === 'ja' && t.ja) return { ...t, ...t.ja }
  if (locale === 'es' && t.es) return { ...t, ...t.es }
  if (locale === 'ko' && t.ko) return { ...t, ...t.ko }
  if (locale === 'ca' && t.ca) return { ...t, ...t.ca }
  return t
}
