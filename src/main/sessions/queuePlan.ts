import { areaOf } from '../../shared/areas'
import { byPriority } from '../../shared/sessions'
import { ticketLabel, type Service } from '../../shared/repo'
import type { Area, QueuePlan, Ticket } from '../../shared/types'
import { oneLine, openingPrompt, parseAnswer } from './claudeLaunch'
import { newAreasAsk, numberHint, TRIAGE_SCHEMA, usableArea, type Issue } from './triage'

const QUEUE_BODY_BYTES = 2_000

/** The JSON Schema Claude's queue plan must match. */
export const QUEUE_SCHEMA = {
  type: 'object',
  properties: {
    tickets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          number: { type: 'integer' },
          area: { type: 'string' },
          blockedBy: { type: 'array', items: { type: 'integer' } }
        },
        required: ['number', 'area', 'blockedBy'],
        additionalProperties: false
      }
    },
    newAreas: TRIAGE_SCHEMA.properties.newAreas,
    reason: { type: 'string' }
  },
  required: ['tickets', 'newAreas', 'reason'],
  additionalProperties: false
}

/** The prompt that asks Claude for the areas of a set of tickets and the links between them and other open issues. */
export function queuePrompt(
  set: Ticket[],
  areas: Area[],
  open: (Issue & { area?: string; blockedBy?: { key: string; number: number }[] })[],
  service: Service
): string {
  const areaList = areas.length
    ? [
        'For each issue without an area, pick exactly one of these area labels as "area", and leave "newAreas" empty:',
        ...areas.map((a) => `- ${oneLine(`${a.name}: ${a.description}`)}`)
      ]
    : [newAreasAsk(service, 'Pick one of them as each issue\'s "area".')]
  return [
    `Plan the order of the ${set.length} issues below. Read the code in the current folder if it helps you decide. Don't change any files.`,
    '',
    ...areaList,
    'For an issue that already has an area, return that area.',
    '',
    `In "tickets", return one entry per issue with its number. In its "blockedBy", list only blockers it does not already have: the numbers of open issues from this list that must merge before it can start${numberHint(service, set[0].key)}. Never make two issues wait on each other, directly or through other issues.`,
    ...open.map((i) => {
      const notes = [
        i.area,
        i.blockedBy?.length && `blocked by ${i.blockedBy.map(ticketLabel).join(', ')}`
      ].filter(Boolean)
      return `- ${oneLine(`${ticketLabel(i)} ${i.title}${notes.length ? ` (${notes.join('; ')})` : ''}`)}`
    }),
    '',
    'In "reason", explain the order in one or two sentences.',
    '',
    ...set.flatMap((t) => [
      '---',
      `Area: ${areaOf(t.labels) ?? 'none'}`,
      `Already blocked by: ${t.blockedBy.map(ticketLabel).join(', ') || 'nothing'}`,
      openingPrompt(t, service, undefined, QUEUE_BODY_BYTES),
      ''
    ])
  ].join('\n')
}

/** A cycle that an `added` link closes in `links`, both maps from an issue to the issues blocking it, as a path that ends where it starts. */
export function addedCycle(
  links: Map<string, string[]>,
  added: Map<string, string[]>
): string[] | undefined {
  const pathTo = (from: string, to: string, seen: Set<string>): string[] | undefined => {
    if (from === to) return [to]
    if (seen.has(from)) return undefined
    seen.add(from)
    for (const next of links.get(from) ?? []) {
      const rest = pathTo(next, to, seen)
      if (rest) return [from, ...rest]
    }
    return undefined
  }
  for (const [key, blockers] of added)
    for (const b of blockers) {
      const back = pathTo(b, key, new Set())
      if (back) return [key, ...back]
    }
  return undefined
}

/** Each ticket's open blockers as a map from its key to theirs, with `extra` links added. */
const linksOf = (all: Ticket[], extra: Map<string, string[]> = new Map()): Map<string, string[]> =>
  new Map(all.map((t) => [t.key, [...t.blockedBy.map((b) => b.key), ...(extra.get(t.key) ?? [])]]))

/** Throws when an `added` link closes a cycle in the board's links, naming it with `labelOf`. */
export function refuseCycle(
  all: Ticket[],
  added: Map<string, string[]>,
  labelOf: (key: string) => string,
  who: string
): Map<string, string[]> {
  const links = linksOf(all, added)
  const cycle = addedCycle(links, added)
  if (cycle) throw new Error(`${who} links that form a cycle: ${cycle.map(labelOf).join(' → ')}`)
  return links
}

/** Reads Claude's queue plan, keeps existing areas, drops links that exist or aren't open issues, refuses a cycle, and orders the set so blockers come first. */
export function parseQueuePlan(
  stdout: string,
  ctx: { set: Ticket[]; all: Ticket[]; areas: Area[]; open: Issue[]; service: Service }
): QueuePlan {
  const { set, all, areas, open, service } = ctx
  const out = parseAnswer<{
    structured_output?: {
      tickets: { number: number; area: string; blockedBy: number[] }[]
      newAreas: Area[]
      reason: string
    }
  }>(stdout, 'Queue plan').structured_output
  if (!out) throw new Error("Queue plan failed: Claude didn't return an answer")
  const newAreas = areas.length ? [] : out.newAreas
  if (!newAreas.every((a) => usableArea(a, service)))
    throw new Error("Queue plan failed: Claude proposed an area label Sandtable can't use")
  const names = new Set([...areas, ...newAreas].map((a) => a.name))

  const added = new Map<string, Issue[]>()
  const planned = set.map((t) => {
    const entry = out.tickets.find((x) => x.number === t.number)
    const has = areaOf(t.labels)
    if (!entry && !has) throw new Error(`Claude left out ${ticketLabel(t)}`)
    if (!has && !names.has(entry!.area))
      throw new Error(
        `Claude picked "${entry!.area}" for ${ticketLabel(t)}, which isn't one of the area labels`
      )
    added.set(
      t.key,
      open.filter(
        (i) =>
          i.number !== t.number &&
          entry?.blockedBy.includes(i.number) &&
          !t.blockedBy.some((b) => b.key === i.key)
      )
    )
    return { t, area: has ?? entry!.area, addArea: !has }
  })

  const titled = new Map([...all, ...open].map((i) => [i.key, i]))
  const links = refuseCycle(
    all,
    new Map([...added].map(([k, v]) => [k, v.map((i) => i.key)])),
    (k) => (titled.has(k) ? ticketLabel(titled.get(k)!) : k),
    'Claude proposed'
  )

  const inSet = new Set(set.map((t) => t.key))
  const depth = new Map<string, number>()
  const depthOf = (key: string): number => {
    if (!depth.has(key)) {
      depth.set(key, 0)
      depth.set(
        key,
        Math.max(
          0,
          ...links
            .get(key)!
            .filter((b) => inSet.has(b))
            .map((b) => depthOf(b) + 1)
        )
      )
    }
    return depth.get(key)!
  }
  return {
    tickets: planned
      .map(({ t, area, addArea }) => ({ t, area, addArea, depth: depthOf(t.key) }))
      .sort((a, b) => a.depth - b.depth || byPriority(a.t, b.t))
      .map(({ t, area, addArea }) => ({
        key: t.key,
        number: t.number,
        title: t.title,
        area,
        addArea,
        after: [
          ...t.blockedBy.map((b) => ({
            key: b.key,
            number: b.number,
            title: b.title,
            added: false
          })),
          ...added
            .get(t.key)!
            .map(({ key, number, title }) => ({ key, number, title, added: true }))
        ]
      })),
    newAreas,
    reason: out.reason
  }
}
