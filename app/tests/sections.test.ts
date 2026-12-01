import { describe, expect, it, vi } from 'vitest'

// The commands play what changed; no audio here.
vi.mock('../src/audio/engine', () => ({ playback: { preload: async () => {}, reloadClips: async () => {}, position: () => 0 } }))
vi.mock('../src/api', () => ({ api: {} }))

import { sectionDuplicate, sectionRemove, sectionsJoin } from '../src/arrange/commands'
import { duplicateSection, joinSections, removeSection } from '../src/arrange/sections'
import { useProject } from '../src/store/project'
import { layout } from '../src/generate/structure'
import { clipEnd, makeMarker, newProject, splitClip } from '../src/lib/project'
import type { AudioClip, Clip, PatternClip, Project } from '../src/types/project'

const sample = { relPath: 'x.wav', id: 1, name: 'x', kind: 'loop', category: 'melodic', bars: 4, durationS: 8, bpm: 120 } as AudioClip['sample']

function audio(id: string, start: number, length: number, extra: Partial<AudioClip> = {}): AudioClip {
  return { id, type: 'audio', laneId: 'l', start, length, gainDb: 0, trimBeats: 0, sample, ...extra }
}

/** Intro 8 bars, Drop 1 16, Break 8, Drop 2 16 (beats: 0, 32, 96, 128, 192). */
function track(): Project {
  const p = newProject('t', 120)
  p.lengthBars = 48
  const sections = layout([{ kind: 'intro', bars: 8 }, { kind: 'drop', bars: 16 }, { kind: 'break', bars: 8 }, { kind: 'drop', bars: 16 }])
  p.markers = sections.map((s) => makeMarker(s.label, s.start * 4, (s.start + s.bars) * 4))
  p.generation = { sections } as Project['generation']
  p.loop = { start: 128, end: 160, enabled: true }
  p.clips = [
    audio('kick-drop1', 32, 64),
    audio('pad', 0, 192, { trimBeats: 0, filter: { type: 'lowpass', from: 200, to: 3200, q: 0.7 } }),  // the whole track
    audio('riser', 80, 16),                // the end of Drop 1
    audio('kick-drop2', 128, 64),
  ]
  return p
}

const marker = (p: Project, name: string) => p.markers.find((m) => m.name === name)!
const at = (p: Project) => p.clips.map((c) => [c.start, clipEnd(c)]).sort((a, b) => a[0] - b[0] || a[1] - b[1])

describe('duplicateSection', () => {
  it('puts a copy right after the section and moves the rest later', () => {
    const p = track()
    const id = duplicateSection(p, marker(p, 'Drop 1').id)!
    const sorted = [...p.markers].sort((a, b) => a.start - b.start).map((m) => [m.name, m.start, m.end])
    expect(sorted).toEqual([['Intro', 0, 32], ['Drop 1', 32, 96], ['Drop 2', 96, 160], ['Break', 160, 192], ['Drop 3', 192, 256]])
    expect(p.markers.find((m) => m.id === id)!.start).toBe(96)
    expect(p.lengthBars).toBe(64)
    expect(p.loop).toEqual({ start: 192, end: 224, enabled: true })
    expect(p.generation!.sections.map((s) => [s.label, s.start, s.bars])).toEqual([
      ['Intro', 0, 8], ['Drop 1', 8, 16], ['Drop 2', 24, 16], ['Break', 40, 8], ['Drop 3', 48, 16]])
    const kicks = p.clips.filter((c) => !c.filter && c.length === 64)
    expect(kicks.map((c) => c.start).sort((a, b) => a - b)).toEqual([32, 96, 192])
    // The riser at the end of Drop 1 is in the copy too.
    expect(p.clips.filter((c) => c.length === 16 && (c.start === 80 || c.start === 144))).toHaveLength(2)
  })

  it('cuts a clip crossing the section into pieces that play on as before', () => {
    const p = track()
    duplicateSection(p, marker(p, 'Drop 1').id)
    const pads = p.clips.filter((c): c is AudioClip => c.type === 'audio' && c.filter != null)
      .sort((a, b) => a.start - b.start)
    expect(pads.map((c) => [c.start, c.length, c.trimBeats])).toEqual([[0, 96, 0], [96, 64, 0], [160, 96, 0]])
    // The copy sweeps as the original section did; the rest goes on from where the section ended.
    expect(pads[1].filter!.from).toBeCloseTo(200 * 16 ** (32 / 192))
    expect(pads[1].filter!.to).toBeCloseTo(200 * 16 ** (96 / 192))
    expect(pads[2].filter!.from).toBeCloseTo(200 * 16 ** (96 / 192))
    expect(pads[2].filter!.to).toBe(3200)
  })
})

describe('removeSection', () => {
  it('takes the section out and moves the rest back with no gap', () => {
    const p = track()
    removeSection(p, marker(p, 'Break').id)
    expect(p.markers.map((m) => [m.name, m.start, m.end])).toEqual([['Intro', 0, 32], ['Drop 1', 32, 96], ['Drop 2', 96, 160]])
    expect(p.lengthBars).toBe(40)
    expect(p.loop).toEqual({ start: 96, end: 128, enabled: true })
    expect(p.generation!.sections.map((s) => [s.label, s.start, s.bars])).toEqual([['Intro', 0, 8], ['Drop 1', 8, 16], ['Drop 2', 24, 16]])
    expect(at(p)).toEqual([[0, 96], [32, 96], [80, 96], [96, 160], [96, 160]])
  })

  it('removes the clips inside, cuts the ones crossing its edges and renumbers the drops', () => {
    const p = track()
    removeSection(p, marker(p, 'Drop 1').id)
    expect(p.markers.map((m) => m.name)).toEqual(['Intro', 'Break', 'Drop'])
    expect(p.clips.some((c) => c.id === 'kick-drop1' || c.id === 'riser')).toBe(false)
    const pads = p.clips.filter((c) => c.filter).sort((a, b) => a.start - b.start) as AudioClip[]
    expect(pads.map((c) => [c.start, c.length, c.trimBeats])).toEqual([[0, 32, 0], [32, 96, 0]])
    expect(pads[1].filter!.from).toBeCloseTo(200 * 16 ** (96 / 192))
  })

  it('keeps a pattern playing its steps where they were after the cut', () => {
    const p = track()
    const hat: PatternClip = { id: 'hat', type: 'pattern', laneId: 'l', start: 0, length: 192, gainDb: 0, patternBars: 1,
      steps: Array.from({ length: 16 }, (_, i) => (i === 3 ? 3 : 0)), sample: { ...sample, kind: 'oneshot' } }
    p.clips = [hat as Clip]
    removeSection(p, marker(p, 'Intro').id)
    expect(p.clips).toHaveLength(1)
    expect(p.clips[0]).toMatchObject({ start: 0, length: 160 })
    expect((p.clips[0] as PatternClip).steps[3]).toBe(3)
    expect(splitClip(hat, 32)![1]).toMatchObject({ steps: (p.clips[0] as PatternClip).steps })
  })
})

describe('joinSections', () => {
  it('makes one section from the first to the last, named as the first, the drops numbered again', () => {
    const p = track()
    const id = joinSections(p, [marker(p, 'Break').id, marker(p, 'Drop 1').id])!
    expect(p.markers.map((m) => [m.name, m.start, m.end])).toEqual([['Intro', 0, 32], ['Drop 1', 32, 128], ['Drop 2', 128, 192]])
    expect(p.markers.find((m) => m.id === id)!.name).toBe('Drop 1')
    expect(p.generation!.sections.map((s) => [s.label, s.start, s.bars])).toEqual([['Intro', 0, 8], ['Drop 1', 8, 24], ['Drop 2', 32, 16]])
    expect(p.clips).toHaveLength(4)
  })
})

describe('section commands on the track on screen', () => {
  it('duplicate, remove and join as one undoable edit each', () => {
    useProject.getState().load(track(), null)
    const st = () => useProject.getState()
    sectionDuplicate(marker(st().project, 'Drop 1').id)
    expect(st().project.markers.map((m) => m.name).sort()).toEqual(['Break', 'Drop 1', 'Drop 2', 'Drop 3', 'Intro'])
    expect(st().project.lengthBars).toBe(64)
    expect(st().selectedMarker).toBe(marker(st().project, 'Drop 2').id)
    sectionsJoin([marker(st().project, 'Drop 1').id, marker(st().project, 'Drop 2').id])
    expect([...st().project.markers].sort((a, b) => a.start - b.start).map((m) => [m.name, m.start, m.end]))
      .toEqual([['Intro', 0, 32], ['Drop 1', 32, 160], ['Break', 160, 192], ['Drop 2', 192, 256]])
    sectionRemove(marker(st().project, 'Break').id)
    expect(st().project.lengthBars).toBe(56)
    st().undo()
    st().undo()
    st().undo()
    expect(st().project.markers.map((m) => m.name)).toEqual(['Intro', 'Drop 1', 'Break', 'Drop 2'])
    expect(st().project.lengthBars).toBe(48)
    expect(at(st().project)).toEqual(at(track()))
  })
})
