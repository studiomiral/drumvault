// Stem export (SCOPE.md §6.5): one project folder ("Generated 08 - 124 BPM - E minor") with
// `masters/` (the mixdown, and mastered.wav: the mixdown through Ozone 11 in the engine), `stems/`
// (one full-length WAV per lane, named as the lane) and `midi/` (the bass or piano part, the pad
// and each chord stab lane, named as their lanes). Every WAV has the same length and starts at the range start.
//
// One render pass in the common case. In 24-bit mode, once a stem would clip, the rest are only
// measured (not written), and everything is rendered again with every stem lowered by the same
// amount (auto-gain: the loudest peak at -0.26 dBFS), so the balance between them stays.

import { api } from '../api'
import { renderLanes, type RenderRange } from '../audio/render'
import { encodeWav, peakOf, type WavFormat } from '../audio/wav'
import { formatBpm } from '../lib/format'
import { bassNotes, isStabClip, notesMidi, stabNotes } from '../lib/midi'
import { BEATS_PER_BAR } from '../lib/project'
import type { MasterResult, PreflightResult, PreflightSection } from '../types/engine'
import type { Project } from '../types/project'
import type { VocalMeta } from '../vocals/plan'
import { describeTrack, houseTags } from './describe'

export interface ExportOptions {
  /** The folder the project folder goes in. */
  dir: string
  /** The project folder's name. */
  folder: string
  range: RenderRange
  format: WavFormat
  sampleRate: number
  laneIds: string[]
  /** The masters: the mixdown, and mastered.wav made from it. */
  master: boolean
  /** The bass (or piano) part and the chord stabs as MIDI. */
  midi: boolean
  /** Linear gain applied to every stem (auto-gain); 1 = none. */
  gain: number
}

/** Auto-gain's target: the loudest stem's peak (≈ -0.26 dBFS). */
export const AUTO_GAIN_PEAK = 0.97

export type ExportSub = 'masters' | 'stems' | 'midi'

export interface ExportTarget {
  key: string          // lane id or "master"
  label: string
  sub: ExportSub
  file: string
}

export interface ExportResult {
  written: string[]
  /** Highest peak of all stems (linear, before gain). */
  maxPeak: number
  /** The gain every stem was written with (linear): below 1 when auto-gain lowered them so none clips in 24-bit. */
  gain: number
  /** How mastered.wav came out, or why it wasn't made. */
  mastered?: MasterResult
  masterError?: string
  /** The pre-flight of the masters (SCOPE.md §6.5a), or why there is none. */
  preflight?: PreflightResult
  preflightError?: string
}

export const MIXDOWN_FILE = 'mixdown.wav'
export const MASTERED_FILE = 'mastered.wav'
/** With vocals, House of Tracks also wants the masters without them. */
export const MIXDOWN_INSTRUMENTAL_FILE = 'mixdown instrumental.wav'
export const MASTERED_INSTRUMENTAL_FILE = 'mastered instrumental.wav'

/** The vocal lanes (SCOPE.md §6.11): what the instrumental masters leave out. */
export const VOCAL_LANES = new Set(['Vocal', 'Vocal Chops'])

/** The vocal takes a project sings (their ids), from its phrase renders and chops. */
export function vocalTakes(project: Project): string[] {
  const ids = project.clips.flatMap((c) => {
    if (c.type === 'audio' && c.bass?.role === 'vocal' && c.bass.vocal) return [c.bass.vocal.take]
    const m = /^Vocals\/([\w-]+)\//.exec(c.sample.relPath)
    return m ? [m[1]] : []
  })
  return [...new Set(ids)]
}

/** The music loops a project plays (their ids, SCOPE.md §6.11b), from its renders. */
export function musicLoopsOf(project: Project): string[] {
  return [...new Set(project.clips.flatMap((c) => (c.type === 'audio' && c.bass?.role === 'music' && c.bass.music ? [c.bass.music.loop] : [])))]
}

/** Whether the project sings: a vocal lane with clips that plays (unmuted). */
export function hasVocals(project: Project): boolean {
  return project.lanes.some((l) => VOCAL_LANES.has(l.name) && !l.mute && project.clips.some((c) => c.laneId === l.id))
}

export function safeName(s: string): string {
  return s.replace(/[/\\:*?"<>|\x00-\x1f]/g, '-').trim() || 'Untitled'
}

/** The text file at the top of the export folder: the track's tempo, key and length, and where its vocals come from. */
export const INFO_FILE = 'info.txt'

/** What info.txt says about a track (SCOPE.md §6.5); the Upload page reads it back (§6.5b). */
export interface TrackInfo {
  /** The project folder's name ("Bring It - 129 BPM - F# minor"). */
  title: string
  /** As written: "129", "122.50". */
  bpm: string
  /** "F# minor", or "none". */
  key: string
  /** "5:27 (176 bars)". */
  length: string
  /** The "About the track" lines without the Tags line, one per line. */
  description: string
  /** Three of House of Tracks' tags (HOT_TAGS). */
  tags: string[]
  /** The credits block under "Vocals", one line per line ('' for a track that doesn't sing). */
  vocals: string
}

/**
 * info.txt (SCOPE.md §6.5): the track (title, BPM, key, length), a short description of it (describe.ts) and, for each vocal it sings, where
 * it is from: a Splice loop's file, pack, label and the pack's page; a made vocal's ElevenLabs credit.
 */
export function infoText(project: Project, o: Pick<ExportOptions, 'folder' | 'range'>, takes: VocalMeta[]): string {
  return formatInfo(trackInfo(project, o, takes))
}

/** What info.txt holds for this export. */
export function trackInfo(project: Project, o: Pick<ExportOptions, 'folder' | 'range'>, takes: VocalMeta[]): TrackInfo {
  const bars = Math.round((o.range.endBeat - o.range.startBeat) / BEATS_PER_BAR)
  const seconds = Math.round(((o.range.endBeat - o.range.startBeat) * 60) / project.bpm)
  const key = project.generation?.key
  const sung = vocalTakes(project).map((id) => takes.find((t) => t.id === id)).filter((t): t is VocalMeta => !!t)
  const credits: string[] = []
  for (const t of sung) {
    if (t.source === 'splice') {
      const sp = t.splice
      credits.push(`- ${sp?.file ?? t.id}`, `  Splice pack: ${sp?.pack ?? 'unknown'}${sp?.label ? ` (${sp.label})` : ''}`, `  ${sp?.url ?? 'Link: unknown'}`)
    } else {
      credits.push(`- “${t.lines.join(' / ')}”`, `  AI-generated with ElevenLabs (${t.voice ?? 'voice'}, ${t.mood ?? 'mood'}); lyrics written for this app`)
    }
  }
  return {
    title: o.folder,
    bpm: formatBpm(project.bpm),
    key: key ? keyName(key) : 'none',
    length: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} (${bars} bars)`,
    description: describeTrack(project, sung).join('\n'),
    tags: houseTags(project, sung),
    vocals: credits.join('\n'),
  }
}

/** info.txt's text. */
export function formatInfo(i: TrackInfo): string {
  const lines = [`Title: ${i.title}`, `BPM: ${i.bpm}`, `Key: ${i.key}`, `Length: ${i.length}`]
  lines.push('', 'About the track', ...(i.description ? i.description.split('\n') : []), `Tags: ${i.tags.join(', ')}`)
  lines.push('', i.vocals ? 'Vocals' : 'Vocals: none', ...(i.vocals ? i.vocals.split('\n') : []))
  return `${lines.join('\n')}\n`
}

/**
 * info.txt read back (the Upload page, SCOPE.md §6.5b). Lenient: a field it doesn't find is ''
 * (tags: none), so an older or hand-edited file still lists.
 */
export function parseInfoText(text: string): TrackInfo {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const field = (name: string) => {
    const l = lines.find((x) => x.startsWith(`${name}:`))
    return l ? l.slice(name.length + 1).trim() : ''
  }
  // A block runs from its heading to the next blank line (the vocals: to the end).
  const block = (heading: string, toEnd = false) => {
    const at = lines.findIndex((x) => x.trim() === heading)
    if (at < 0) return []
    const rest = lines.slice(at + 1)
    const end = toEnd ? rest.length : rest.findIndex((x) => !x.trim())
    return rest.slice(0, end < 0 ? rest.length : end)
  }
  // (Older exports said the arrangement too: "Arrangement: 176 bars; …". It's left out.)
  const about = block('About the track').filter((x) => !x.startsWith('Arrangement:'))
  const tagLine = about.find((x) => x.startsWith('Tags:'))
  const vocals = block('Vocals', true)
  while (vocals.length && !vocals[vocals.length - 1].trim()) vocals.pop()
  return {
    title: field('Title'),
    bpm: field('BPM'),
    key: field('Key'),
    length: field('Length'),
    description: about.filter((x) => x !== tagLine).join('\n'),
    tags: tagLine ? tagLine.slice(5).split(',').map((t) => t.trim()).filter(Boolean) : [],
    vocals: vocals.join('\n'),
  }
}

/** The track's own name from its folder's: "Bring It" for "Bring It - 129 BPM - F# minor" (exportFolderName's suffix off). */
export function trackNameOf(title: string): string {
  return title.replace(/ - [\d.]+ BPM( - [A-G][#b]? (major|minor))?$/, '').trim() || title
}

/** Seconds of a Length ("5:27 (176 bars)"), or null. */
export function lengthSeconds(length: string): number | null {
  const m = /^(\d+):(\d{2})/.exec(length.trim())
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** "E minor" for "Em", "F# major" for "F#". */
function keyName(label: string): string {
  return label.endsWith('m') ? `${label.slice(0, -1)} minor` : `${label} major`
}

/** The project folder's default name: the project, its tempo and (a generated track's) key. */
export function exportFolderName(project: Project): string {
  const key = project.generation?.key
  return [project.name, `${formatBpm(project.bpm)} BPM`, ...(key ? [keyName(key)] : [])].join(' - ')
}

export function exportTargets(project: Project, o: Pick<ExportOptions, 'laneIds' | 'master'>): ExportTarget[] {
  const lanes = project.lanes.filter((l) => o.laneIds.includes(l.id) && !l.mute)
  const targets: ExportTarget[] = lanes.map((l) => ({ key: l.id, label: l.name, sub: 'stems', file: `${safeName(l.name)}.wav` }))
  // Two lanes with the same name must not overwrite each other.
  const seen = new Map<string, number>()
  for (const t of targets) {
    const n = (seen.get(t.file) ?? 0) + 1
    seen.set(t.file, n)
    if (n > 1) t.file = t.file.replace(/\.wav$/, ` ${n}.wav`)
  }
  if (o.master) {
    targets.push({ key: 'master', label: 'Mixdown', sub: 'masters', file: MIXDOWN_FILE })
    if (hasVocals(project)) targets.push({ key: 'instrumental', label: 'Mixdown (instrumental)', sub: 'masters', file: MIXDOWN_INSTRUMENTAL_FILE })
  }
  return targets
}

export interface MidiPart {
  role: 'bass' | 'piano' | 'pad' | 'stab'
  file: string
  /** A stab part's lane (a file per stab lane, as its stem). */
  laneId?: string
}

/**
 * The parts written as MIDI, named as their lanes: the bass, the piano and the pad (its chord, notes
 * or progression; a reese its note), and every chord stab
 * lane that sounds (a stab is a one-shot played on several notes: its hits as notes, SCOPE.md §6.9).
 */
export function midiParts(project: Project): MidiPart[] {
  const parts: MidiPart[] = (['bass', 'piano', 'pad'] as const).flatMap((role) => {
    const clip = project.clips.find((c) => c.type === 'audio' && c.bass && (c.bass.role ?? 'bass') === role)
    if (!clip) return []
    const lane = project.lanes.find((l) => l.id === clip.laneId)
    return [{ role, file: `${safeName(lane?.name ?? { bass: 'Bass', piano: 'Piano', pad: 'Pad' }[role])}.mid` }]
  })
  for (const lane of project.lanes) {
    if (lane.mute || !project.clips.some((c) => c.laneId === lane.id && isStabClip(c))) continue
    let file = `${safeName(lane.name)}.mid`
    for (let n = 2; parts.some((p) => p.file === file); n++) file = `${safeName(lane.name)} ${n}.mid`
    parts.push({ role: 'stab', file, laneId: lane.id })
  }
  return parts
}

/** Whether the range is the whole track (the pre-flight asks a DJ intro and outro of that only). */
export function wholeTrack(project: Project, range: RenderRange): boolean {
  return range.startBeat === 0 && range.endBeat === project.lengthBars * BEATS_PER_BAR
}

/**
 * The sections the pre-flight takes its drops from: a generated track's, when the whole track is
 * exported and they still cover it (a track made longer or shorter in Arrange: its drops are found).
 */
export function preflightSections(project: Project, range: RenderRange): PreflightSection[] | null {
  const sections = project.generation?.sections
  if (!sections?.length || !wholeTrack(project, range)) return null
  if (sections.reduce((n, s) => n + s.bars, 0) !== project.lengthBars) return null
  return sections.map((s) => ({ kind: s.kind, start: s.start, bars: s.bars }))
}

/** Absolute path of a subfolder of the export. */
export const exportDir = (o: Pick<ExportOptions, 'dir' | 'folder'>, sub: ExportSub) => `${o.dir}/${safeName(o.folder)}/${sub}`

export async function exportStems(project: Project, o: ExportOptions,
                                  onProgress: (message: string, pct: number) => void,
                                  isCancelled: () => boolean = () => false): Promise<ExportResult> {
  const targets = exportTargets(project, o)
  const result: ExportResult = { written: [], maxPeak: 0, gain: o.gain }
  // A stem would clip in 24-bit: from then on only measured, then all of it again with auto-gain.
  let clips = false
  const unmuted = project.lanes.filter((l) => !l.mute).map((l) => l.id)
  const instrumental = project.lanes.filter((l) => !l.mute && !VOCAL_LANES.has(l.name)).map((l) => l.id)
  for (let i = 0; i < targets.length; i++) {
    if (isCancelled()) break
    const t = targets[i]
    onProgress(`Rendering ${t.label}`, i / targets.length)
    const audio = await renderLanes(project, t.key === 'master' ? unmuted : t.key === 'instrumental' ? instrumental : [t.key], o.range, o.sampleRate, {
      onProgress: (f, what) => onProgress(what === 'bus' ? 'Rendering the drum bus' : `Rendering ${t.label}`, (i + 0.8 * f) / targets.length),
      isCancelled,
    })
    // Cancelled while rendering: the stem ran out in silence, so it isn't written.
    if (isCancelled()) break
    const channels = [audio.getChannelData(0), audio.getChannelData(1)]
    const peak = peakOf(channels)
    result.maxPeak = Math.max(result.maxPeak, peak)
    if (o.format === 'pcm24' && peak * o.gain > 1) clips = true
    if (clips) continue
    onProgress(`Writing ${t.file}`, (i + 0.8) / targets.length)
    await api.writeExportFile(exportDir(o, t.sub), t.file, encodeWav(channels, o.sampleRate, o.format, o.gain))
    result.written.push(`${t.sub}/${t.file}`)
    if ((t.key === 'master' || t.key === 'instrumental') && !isCancelled()) {
      // The master is made from the mixdown as written; the rest of the export stands if it fails.
      const out = t.key === 'master' ? MASTERED_FILE : MASTERED_INSTRUMENTAL_FILE
      onProgress(`Mastering ${t.key === 'master' ? '' : 'the instrumental '}with Ozone 11`, (i + 0.9) / targets.length)
      try {
        const m = await api.masterMixdown(exportDir(o, 'masters'), t.file, out, o.format)
        if (t.key === 'master') result.mastered = m
        result.written.push(`masters/${out}`)
      } catch (e) {
        result.masterError = (e as Error).message
      }
      if (t.key === 'master' && !isCancelled()) {
        // The pre-flight: the masters as written, measured before they go out. It changes nothing.
        onProgress('Checking the masters', (i + 0.95) / targets.length)
        try {
          result.preflight = await api.preflight(exportDir(o, 'masters'), t.file, result.mastered ? out : null, {
            bpm: project.bpm, sections: preflightSections(project, o.range), key: project.generation?.key ?? null,
            whole: wholeTrack(project, o.range),
          })
        } catch (e) {
          result.preflightError = (e as Error).message
        }
      }
    }
  }
  if (clips && !isCancelled()) {
    const gain = AUTO_GAIN_PEAK / result.maxPeak
    const db = (-20 * Math.log10(gain)).toFixed(1)
    return exportStems(project, { ...o, gain }, (message, pct) => onProgress(`${message} · auto-gain −${db} dB`, pct), isCancelled)
  }
  const parts = o.midi ? midiParts(project) : []
  if (parts.length && !isCancelled()) {
    const midis = parts.some((p) => p.role !== 'stab') ? await api.listMidi() : []
    const hits = parts.some((p) => p.role === 'stab') ? await api.listHits() : []
    for (const { file, role, laneId } of parts) {
      const notes = role === 'stab' ? stabNotes(project, laneId!, hits) : bassNotes(project, midis, role)
      const data = notesMidi(notes, project.bpm, o.range.startBeat, o.range.endBeat, file.replace(/\.mid$/, ''))
      await api.writeExportFile(exportDir(o, 'midi'), file, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
      result.written.push(`midi/${file}`)
    }
  }
  // info.txt: the track and where its vocals come from (written with the rest, never on its own).
  if (!isCancelled() && result.written.length) {
    const text = infoText(project, o, await api.listVocals())
    const data = new TextEncoder().encode(text)
    await api.writeExportFile(`${o.dir}/${safeName(o.folder)}`, INFO_FILE, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
    result.written.push(INFO_FILE)
  }
  // House of Tracks takes each vocal once: the takes this track sings are used now.
  const sung = vocalTakes(project)
  if (sung.length && !isCancelled() && result.written.length) await api.markVocalsUsed(sung, safeName(o.folder))
  // Its music loop likewise: never offered to a new track again (SCOPE.md §6.11b).
  const played = musicLoopsOf(project)
  if (played.length && !isCancelled() && result.written.length) await api.markMusicLoopsUsed(played, safeName(o.folder))
  onProgress('Done', 1)
  return result
}
