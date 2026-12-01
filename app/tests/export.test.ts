import { describe, expect, it, vi } from 'vitest'

// The exporter talks to the app through `window.drumvault`; naming needs none of it.
vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window = { drumvault: {} }
})

import { exportDir, exportFolderName, exportTargets, hasVocals, midiParts, preflightSections, vocalTakes, wholeTrack } from '../src/arrange/exporter'
import { newProject } from '../src/lib/project'
import type { AudioClip, Project } from '../src/types/project'

function track(): Project {
  const p = newProject('Generated 08', 124)
  const lane = (name: string) => ({ ...p.lanes[0], id: name.toLowerCase().replace(/\s/g, '-'), name, mute: false })
  p.lanes = [lane('Kick'), lane('Clap 2'), lane('Bass'), lane('Stab'), { ...lane('Hats'), mute: true }]
  const part = (laneId: string, role: 'bass' | 'stab'): AudioClip => ({
    id: `${laneId}-1`, type: 'audio', laneId, start: 0, length: 16, gainDb: 0, trimBeats: 0,
    sample: { relPath: `.drumvault/${role}/x.wav`, id: -1, name: 'x', kind: 'loop', category: 'melodic', bars: 1, durationS: 2, bpm: 124 },
    bass: { role, preset: '/p.SerumPreset', presetName: 'p', midiId: 1, midiName: 'm', transpose: 0 },
  })
  p.clips = [part('bass', 'bass'), part('stab', 'stab')]
  return p
}

describe('export layout', () => {
  it('names the project folder after the project, its tempo and its key', () => {
    const p = track()
    expect(exportFolderName(p)).toBe('Generated 08 - 124 BPM')
    expect(exportFolderName({ ...p, generation: { key: 'Em' } as Project['generation'] })).toBe('Generated 08 - 124 BPM - E minor')
    expect(exportFolderName({ ...p, bpm: 122.5, generation: { key: 'F#' } as Project['generation'] })).toBe('Generated 08 - 122.50 BPM - F# major')
    expect(exportDir({ dir: '/out', folder: 'Generated 08 - 124 BPM' }, 'stems')).toBe('/out/Generated 08 - 124 BPM/stems')
  })

  it('names stems as their lanes and the mixdown in masters, skipping muted lanes', () => {
    const p = track()
    const t = exportTargets(p, { laneIds: p.lanes.map((l) => l.id), master: true })
    expect(t.map((x) => `${x.sub}/${x.file}`)).toEqual(['stems/Kick.wav', 'stems/Clap 2.wav', 'stems/Bass.wav', 'stems/Stab.wav', 'masters/mixdown.wav'])
  })

  it('writes MIDI for the bass and keys parts only, named as their stems', () => {
    expect(midiParts(track())).toEqual([{ role: 'bass', file: 'Bass.mid' }])
  })

  it('writes the pad as MIDI too, named as its lane', () => {
    const p = track()
    p.lanes.push({ ...p.lanes[0], id: 'pad', name: 'Pad', mute: false })
    p.clips.push({ id: 'pad-1', type: 'audio', laneId: 'pad', start: 0, length: 16, gainDb: 0, trimBeats: 0,
      sample: { relPath: '.drumvault/pads/x.wav', id: -1, name: 'x', kind: 'loop', category: 'melodic', bars: 4, durationS: 8, bpm: 124 },
      bass: { role: 'pad', preset: '/p.SerumPreset', presetName: 'p', midiId: 0, midiName: 'Pad', transpose: 0, notes: [[0, 16, 57, 90]], bars: 4 } })
    expect(midiParts(p)).toEqual([{ role: 'bass', file: 'Bass.mid' }, { role: 'pad', file: 'Pad.mid' }])
  })

  it('writes MIDI for every sounding chord stab lane, named as its stem', () => {
    const p = track()
    const stab = (laneId: string) => ({ id: `${laneId}-p`, type: 'pattern', laneId, start: 0, length: 16, gainDb: 0, patternBars: 1, steps: [0, 0, 3],
      sample: { relPath: 'Chord Stabs/organ.wav', id: -1, name: 'organ', kind: 'oneshot', category: 'chord_stab', bars: null, durationS: 0.5 } }) as never
    p.lanes.push({ ...p.lanes[0], id: 'stab-2', name: 'Stab 2', mute: false }, { ...p.lanes[0], id: 'stab-3', name: 'Stab 3', mute: true })
    p.clips.push(stab('stab'), stab('stab-2'), stab('stab-3'))
    expect(midiParts(p)).toEqual([
      { role: 'bass', file: 'Bass.mid' },
      { role: 'stab', file: 'Stab.mid', laneId: 'stab' },
      { role: 'stab', file: 'Stab 2.mid', laneId: 'stab-2' },
    ])
  })

  it('adds the instrumental masters when the track sings, and knows the takes it sings', () => {
    const p = track()
    expect(hasVocals(p)).toBe(false)
    const vocal = { ...p.lanes[0], id: 'vocal', name: 'Vocal', mute: false }
    p.lanes.push(vocal)
    p.clips.push({ id: 'v1', type: 'pattern', laneId: 'vocal', start: 0, length: 4, gainDb: 0, steps: [3],
      sample: { relPath: 'Vocals/2026-11-02_10-00-00/chops/chop-01.wav', id: -1, name: 'chop', kind: 'oneshot', category: 'melodic', bars: null, durationS: 0.3 } } as never)
    expect(hasVocals(p)).toBe(true)
    expect(vocalTakes(p)).toEqual(['2026-11-02_10-00-00'])
    const t = exportTargets(p, { laneIds: p.lanes.map((l) => l.id), master: true })
    expect(t.filter((x) => x.sub === 'masters').map((x) => x.file)).toEqual(['mixdown.wav', 'mixdown instrumental.wav'])
  })

  it('gives the pre-flight the sections of a generated track only while they are the whole track', () => {
    const p = track()
    p.lengthBars = 48
    const whole = { startBeat: 0, endBeat: 48 * 4 }
    expect(wholeTrack(p, whole)).toBe(true)
    expect(preflightSections(p, whole)).toBeNull()   // not a generation: its drops are found
    const sections = [{ kind: 'intro', label: 'Intro', start: 0, bars: 16 }, { kind: 'drop', label: 'Drop', start: 16, bars: 32 }]
    p.generation = { key: 'Em', sections } as Project['generation']
    expect(preflightSections(p, whole)).toEqual([{ kind: 'intro', start: 0, bars: 16 }, { kind: 'drop', start: 16, bars: 32 }])
    // A loop region is not the track, and a track made longer in Arrange has outgrown its sections.
    expect(wholeTrack(p, { startBeat: 64, endBeat: 128 })).toBe(false)
    expect(preflightSections(p, { startBeat: 64, endBeat: 128 })).toBeNull()
    p.lengthBars = 56
    expect(preflightSections(p, { startBeat: 0, endBeat: 56 * 4 })).toBeNull()
  })
})
