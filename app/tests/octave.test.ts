import { describe, expect, it, vi } from 'vitest'

// The commands play what changed; no audio here.
vi.mock('../src/audio/engine', () => ({ playback: { preload: async () => {}, reloadClips: async () => {}, position: () => 0 } }))
vi.mock('../src/api', () => ({ api: {} }))

import { canOctave, octaveSelection } from '../src/arrange/commands'
import { bassPath } from '../src/audio/schedule'
import { newProject } from '../src/lib/project'
import { useProject } from '../src/store/project'
import type { AudioClip, BassRender, Clip, PatternClip, SampleRef } from '../src/types/project'

const ref = (category: SampleRef['category'], kind: SampleRef['kind'] = 'oneshot'): SampleRef =>
  ({ relPath: `${category}.wav`, id: 1, name: category, kind, category, bars: kind === 'loop' ? 4 : null, durationS: 1 })

function rendered(id: string, role: BassRender['role'], transpose = 0): AudioClip {
  const bass: BassRender = { role, preset: '/p.SerumPreset', presetName: 'P', midiId: 0, midiName: 'Pad', transpose, notes: [[0, 4, 48, 100]], bars: 4 }
  return { id, type: 'audio', laneId: id, start: 0, length: 16, gainDb: 0, trimBeats: 0, bass, sample: { ...ref('melodic', 'loop'), relPath: bassPath(bass, 124) } }
}
const pattern = (id: string, category: SampleRef['category'], pitch?: number): PatternClip =>
  ({ id, type: 'pattern', laneId: id, start: 0, length: 16, gainDb: 0, patternBars: 1, steps: [3, 0, 0, 0], sample: ref(category), ...(pitch ? { pitch } : {}) })

function load(clips: Clip[]) {
  const p = newProject('t', 124)
  p.clips = clips
  useProject.getState().load(p, null)
  useProject.getState().select(clips.map((c) => c.id))
}
const clip = (id: string) => useProject.getState().project.clips.find((c) => c.id === id)!

describe('octaveSelection', () => {
  it('moves the melodic clips of a selection an octave, the drums and FX not', () => {
    load([rendered('bass', 'bass'), rendered('pad', 'pad', -2), rendered('strings', 'strings'), pattern('stab', 'chord_stab', -3),
      pattern('kick', 'kick'), pattern('hit', 'fx_impact'), rendered('vocal', 'vocal'), rendered('music', 'music', 2)])
    expect(octaveSelection(1)).toBe(4)
    const b = (id: string) => (clip(id) as AudioClip).bass!
    expect([b('bass').transpose, b('pad').transpose, b('strings').transpose]).toEqual([12, 10, 12])
    expect(clip('pad').sample.relPath).toBe(bassPath(b('pad'), 124))
    expect(clip('stab').pitch).toBe(9)
    expect(clip('kick').pitch).toBeUndefined()
    expect(clip('hit').pitch).toBeUndefined()
    expect([b('vocal').transpose, b('music').transpose]).toEqual([0, 2])
    // Down again: back where it was, as one undoable edit each.
    octaveSelection(-1)
    expect(b('pad').transpose).toBe(-2)
    expect(clip('stab').pitch).toBe(-3)
    useProject.getState().undo()
    expect(b('pad').transpose).toBe(10)
  })

  it('stops two octaves from the original', () => {
    load([rendered('bass', 'bass', 18), pattern('stab', 'chord_stab', -20)])
    // Up: only the stab can go.
    expect(octaveSelection(1)).toBe(1)
    expect([(clip('bass') as AudioClip).bass!.transpose, clip('stab').pitch]).toEqual([18, -8])
    expect(octaveSelection(1)).toBe(1)
    expect(octaveSelection(1)).toBe(1)
    expect(octaveSelection(1)).toBe(0)
    expect([(clip('bass') as AudioClip).bass!.transpose, clip('stab').pitch]).toEqual([18, 16])
  })

  it('knows which clips are melodic', () => {
    expect([rendered('s', 'strings'), rendered('a', 'ambience'), pattern('d', 'disco_hit'), pattern('h', 'hat')].map(canOctave))
      .toEqual([true, false, true, false])
  })
})
