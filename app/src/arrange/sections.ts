// Section edits from a section marker's menu (SCOPE.md §6.4): duplicate a section (its copy goes
// in right after it, the rest of the track moving later to make room) or remove one (the rest of
// the track moving back so no silence is left). Clips crossing the section's edges are split there
// (playing on as before), so every lane is cut alike. The markers, the loop region, the track's
// length and a generated track's sections move with the clips.

import { layout, type Section } from '../generate/structure'
import { BEATS_PER_BAR, clipEnd, splitClip, uid } from '../lib/project'
import type { Clip, Marker, Project } from '../types/project'

const EPS = 1e-9

/** The part of `c` inside [start, end), or null when none of it is. */
function pieceIn(c: Clip, start: number, end: number): Clip | null {
  if (c.start >= end - EPS || clipEnd(c) <= start + EPS) return null
  let piece = c
  if (piece.start < start - EPS) piece = splitClip(piece, start)![1]
  if (clipEnd(piece) > end + EPS) piece = splitClip(piece, end)![0]
  return piece
}

/** The clips with every one crossing `beat` split there. */
function splitAt(clips: Clip[], beat: number): Clip[] {
  return clips.flatMap((c) => (c.start < beat - EPS && clipEnd(c) > beat + EPS ? splitClip(c, beat)! : [c]))
}

/** Section names as the generator gives them ("Drop 2"), numbered again in order; other names stay. */
const NUMBERED = /^(Intro|Build|Drop|Break|Breakdown|Outro)(?: (\d+))?$/

function renumber(markers: Marker[]): void {
  const sorted = [...markers].sort((a, b) => a.start - b.start)
  const kind = (m: Marker) => NUMBERED.exec(m.name)?.[1]
  const total = new Map<string, number>()
  for (const m of sorted) if (kind(m)) total.set(kind(m)!, (total.get(kind(m)!) ?? 0) + 1)
  const seen = new Map<string, number>()
  for (const m of sorted) {
    const k = kind(m)
    if (!k) continue
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    m.name = total.get(k)! > 1 ? `${k} ${n}` : k
  }
}

/** The generated section the marker stands for (same start and length), if the track still has one. */
function sectionOf(p: Project, m: Marker): number {
  const s = p.generation?.sections ?? []
  return s.findIndex((x) => x.start * BEATS_PER_BAR === m.start && (x.start + x.bars) * BEATS_PER_BAR === m.end)
}

/**
 * The section of marker `id` played twice: a copy of every clip in it (cut at its edges) goes in
 * right after it, and what came after moves later by its length. Returns the copy's marker id.
 */
export function duplicateSection(p: Project, id: string): string | null {
  const m = p.markers.find((x) => x.id === id)
  if (!m || m.end <= m.start) return null
  const span = m.end - m.start
  const copies = p.clips.flatMap((c) => {
    const piece = pieceIn(c, m.start, m.end)
    return piece ? [{ ...structuredClone(piece), id: uid('c'), start: piece.start + span }] : []
  })
  p.clips = [...splitAt(p.clips, m.end).map((c) => (c.start >= m.end - EPS ? { ...c, start: c.start + span } : c)), ...copies]
  for (const k of p.markers) {
    if (k.start >= m.end - EPS) { k.start += span; k.end += span }
    else if (k.end > m.end + EPS) k.end += span
  }
  const copy: Marker = { ...m, id: uid('m'), start: m.end, end: m.end + span }
  p.markers.push(copy)
  renumber(p.markers)
  if (p.loop) {
    if (p.loop.start >= m.end - EPS) { p.loop.start += span; p.loop.end += span }
    else if (p.loop.end > m.end + EPS) p.loop.end += span
  }
  const i = sectionOf(p, m)
  if (p.generation && i >= 0) {
    const s = p.generation.sections
    p.generation.sections = layout([...s.slice(0, i + 1), structuredClone(s[i]), ...s.slice(i + 1)]) as Section[]
  }
  p.lengthBars = Math.ceil((p.lengthBars * BEATS_PER_BAR + span) / BEATS_PER_BAR - EPS)
  return copy.id
}

/**
 * The section of marker `id` taken out: its clips go (clips crossing its edges are cut there),
 * and everything after it moves back by its length, so no silence is left.
 */
export function removeSection(p: Project, id: string): boolean {
  const m = p.markers.find((x) => x.id === id)
  if (!m || m.end <= m.start) return false
  const span = m.end - m.start
  p.clips = splitAt(splitAt(p.clips, m.start), m.end)
    .filter((c) => c.start < m.start - EPS || c.start >= m.end - EPS)
    .map((c) => (c.start >= m.end - EPS ? { ...c, start: c.start - span } : c))
  const i = sectionOf(p, m)
  p.markers = p.markers.filter((k) => k.id !== id)
  // Another marker overlapping the section loses the overlap.
  const back = (b: number) => (b >= m.end ? b - span : Math.min(b, m.start))
  p.markers = p.markers.map((k) => ({ ...k, start: back(k.start), end: back(k.end) })).filter((k) => k.end > k.start)
  renumber(p.markers)
  if (p.loop) {
    const loop = { ...p.loop, start: back(p.loop.start), end: back(p.loop.end) }
    p.loop = loop.end > loop.start ? loop : { ...loop, enabled: false }
  }
  if (p.generation && i >= 0) {
    p.generation.sections = layout(p.generation.sections.filter((_, j) => j !== i)) as Section[]
  }
  const removed = Math.max(0, Math.min(m.end, p.lengthBars * BEATS_PER_BAR) - m.start)
  p.lengthBars = Math.max(1, Math.ceil((p.lengthBars * BEATS_PER_BAR - removed) / BEATS_PER_BAR - EPS))
  return true
}

/**
 * Sections joined into one, from the first to the last of them (any in between with them), named
 * as the first. The clips stay as they are; a generated track's sections are joined alike.
 * Returns the joined marker's id.
 */
export function joinSections(p: Project, ids: string[]): string | null {
  const picked = p.markers.filter((m) => ids.includes(m.id)).sort((a, b) => a.start - b.start)
  if (picked.length < 2) return null
  const first = picked[0]
  const end = Math.max(...picked.map((m) => m.end))
  const s = p.generation?.sections ?? []
  const from = s.findIndex((x) => x.start * BEATS_PER_BAR === first.start)
  const to = s.findIndex((x) => (x.start + x.bars) * BEATS_PER_BAR === end)
  p.markers = p.markers.filter((m) => m === first || m.start < first.start || m.end > end)
  first.end = end
  renumber(p.markers)
  if (p.generation && from >= 0 && to >= from) {
    const joined = { ...s[from], bars: s.slice(from, to + 1).reduce((n, x) => n + x.bars, 0) }
    p.generation.sections = layout([...s.slice(0, from), joined, ...s.slice(to + 1)]) as Section[]
  }
  return first.id
}
