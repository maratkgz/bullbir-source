// Notification texts (server side, tiny table). Russian by default; Kyrgyz and English when the
// user's language is 'kg' / 'en'. Payload shape is what the service worker expects.

export type Lang = 'ru' | 'kg' | 'en'

export type PushPayload = { title: string; body: string; url: string; tag: string }

export const LANGS: readonly Lang[] = ['ru', 'kg', 'en']

export function toLang(value: unknown): Lang {
  return value === 'kg' || value === 'en' || value === 'ru' ? value : 'ru'
}

const MAX_TITLE = 80
const MAX_BODY = 180
const MORNING_TITLES_SHOWN = 3

/** Trims to a length on code points (never splits an emoji or a Cyrillic letter pair). */
export function clip(text: string, max: number): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}

/** Russian plural form: 1 задача, 2 задачи, 5 задач. */
export function ruPlural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

type Texts = {
  test: { title: string; body: string }
  reminderTitle: string
  morningTitle: string
  morningTasks: (count: number, titles: string) => string
  morningEmpty: string
  eveningTitle: string
  eveningBody: (left: number) => string
  weeklyTitle: string
  weeklyBody: string
}

const TEXTS: Record<Lang, Texts> = {
  ru: {
    test: { title: 'BullBir', body: 'BullBir: уведомления работают' },
    reminderTitle: 'Напоминание',
    morningTitle: 'Доброе утро!',
    morningTasks: (n, titles) => `${n} ${ruPlural(n, 'задача', 'задачи', 'задач')} на сегодня: ${titles}`,
    morningEmpty: 'На сегодня задач нет — запланируй день в BullBir',
    eveningTitle: 'Привычки',
    eveningBody: (n) => `Отметь привычки: ${n} ${ruPlural(n, 'осталась', 'осталось', 'осталось')}`,
    weeklyTitle: 'Итоги недели',
    weeklyBody: 'Обзор недели готов',
  },
  kg: {
    test: { title: 'BullBir', body: 'BullBir: билдирмелер иштеп жатат' },
    reminderTitle: 'Эскертме',
    morningTitle: 'Кутман таң!',
    morningTasks: (n, titles) => `Бүгүнкү ${n} тапшырма: ${titles}`,
    morningEmpty: 'Бүгүн тапшырма жок — күнүңдү BullBir’де пландап ал',
    eveningTitle: 'Адаттар',
    eveningBody: (n) => `Адаттарыңды белгиле: ${n} калды`,
    weeklyTitle: 'Аптанын жыйынтыгы',
    weeklyBody: 'Аптанын сереги даяр',
  },
  en: {
    test: { title: 'BullBir', body: 'BullBir: notifications are working' },
    reminderTitle: 'Reminder',
    morningTitle: 'Good morning!',
    morningTasks: (n, titles) => `${n} ${n === 1 ? 'task' : 'tasks'} for today: ${titles}`,
    morningEmpty: 'No tasks for today — plan your day in BullBir',
    eveningTitle: 'Habits',
    eveningBody: (n) => `Check off your habits: ${n} left`,
    weeklyTitle: 'Weekly review',
    weeklyBody: 'Your weekly review is ready',
  },
}

function payload(title: string, body: string, url: string, tag: string): PushPayload {
  return { title: clip(title, MAX_TITLE), body: clip(body, MAX_BODY), url, tag }
}

export function testMessage(lang: Lang): PushPayload {
  const t = TEXTS[lang].test
  return payload(t.title, t.body, '/app/dashboard', 'test')
}

export function reminderMessage(lang: Lang, reminder: { id: string; title: string }): PushPayload {
  return payload(TEXTS[lang].reminderTitle, reminder.title || TEXTS[lang].reminderTitle, '/app/reminders', `rem-${reminder.id}`)
}

/** Morning summary: count of today's open tasks and the first three titles, else a gentle nudge. */
export function morningMessage(lang: Lang, openTaskTitles: readonly string[]): PushPayload {
  const t = TEXTS[lang]
  if (openTaskTitles.length === 0) return payload(t.morningTitle, t.morningEmpty, '/app/dashboard', 'morning')
  const shown = openTaskTitles.slice(0, MORNING_TITLES_SHOWN).map((s) => clip(s, 40)).join(', ')
  return payload(t.morningTitle, t.morningTasks(openTaskTitles.length, shown), '/app/dashboard', 'morning')
}

export function eveningMessage(lang: Lang, habitsLeft: number): PushPayload {
  const t = TEXTS[lang]
  return payload(t.eveningTitle, t.eveningBody(habitsLeft), '/app/habits', 'evening')
}

export function weeklyMessage(lang: Lang): PushPayload {
  const t = TEXTS[lang]
  return payload(t.weeklyTitle, t.weeklyBody, '/app/review', 'weekly')
}
