import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { listProjects, projectFileName, readProjectFile, writeProjectFile } from '../electron/fs'
import {
  clipsInRange, contentShift, duplicateClips, formatPosition, formatTime, makeClip, newProject, nextMarkerName, parseProject, presetSteps,
  canReplace, pasteClips, replaceSample, resizePattern, sampleRef, serializeProject, shiftContent, splitClip,
} from '../src/lib/project'
import { SNAP_MIN_PX, snapUnit } from '../src/arrange/geometry'
import { MAX_PX_PER_BEAT, MIN_PX_PER_BEAT } from '../src/store/arrange'
import { useProject } from '../src/store/project'
import type { SampleListItem } from '../src/types/api'
import type { PatternClip } from '../src/types/project'

const sample = (kind: SampleListItem['kind'], category: SampleListItem['category'], bars: number | null = null): SampleListItem => ({
  id: 1, rel_path: `x/${category}.wav`, name: category, kind, category, bpm: 124, bars, body_bars: null, key_label: 'Am',
  key_camelot: '8A', duration_s: 1, channels: 2, favorite: 0, rating: null, tags: null, zip_id: 1, source_code: 'S0001',
})

describe('project model', () => {
  it('formats times as minutes and seconds', () => {
    expect(formatTime(0, true)).toBe('0:00.0')
    expect(formatTime(83.46, true)).toBe('1:23.4')
    expect(formatTime(9.99, true)).toBe('0:09.9')
    expect(formatTime(312.4)).toBe('5:12')
    expect(formatTime((192 * 4 * 60) / 124)).toBe('6:12')
  })

  it('snaps finer the further you zoom in', () => {
    expect(snapUnit(MIN_PX_PER_BEAT)).toBe(32)  // zoomed all the way out: 8 bars
    expect(snapUnit(2)).toBe(8)                 // 2 bars
    expect(snapUnit(12)).toBe(4)                // default zoom: bars
    expect(snapUnit(20)).toBe(1)                // beats
    expect(snapUnit(30)).toBe(0.5)              // 8ths
    expect(snapUnit(56)).toBe(0.25)             // 16ths, where the 16th grid lines appear
    expect(snapUnit(MAX_PX_PER_BEAT)).toBe(0.25)
    expect(snapUnit(12, true)).toBe(1)          // ⌥: four times finer...
    expect(snapUnit(56, true)).toBe(0.25)       // ...but never below a 16th
    for (const px of [MIN_PX_PER_BEAT, 3, 12, 20, 40, MAX_PX_PER_BEAT]) expect(snapUnit(px) * px).toBeGreaterThanOrEqual(SNAP_MIN_PX)
  })

  it('starts with the default lanes, 192 bars, at the given BPM', () => {
    const p = newProject('Song', 124)
    expect(p.lanes.map((l) => l.name)).toEqual(['Kick', 'Clap', 'Snare', 'Hats', 'Perc', 'Tops', 'Groove'])
    expect(p.lengthBars).toBe(192)
    expect(p.bpm).toBe(124)
  })

  it('makes loop clips one loop long and one-shot pattern clips with a category preset', () => {
    const loop = makeClip(sample('loop', 'top', 4), 'L', 8)
    expect(loop).toMatchObject({ type: 'audio', start: 8, length: 16, trimBeats: 0 })
    // A riser (event) is whole bars of audio on the grid, like a loop, never a pattern.
    const riser = makeClip(sample('event', 'fx_riser', 8), 'L', 32)
    expect(riser).toMatchObject({ type: 'audio', start: 32, length: 32, trimBeats: 0 })
    const kick = makeClip(sample('oneshot', 'kick'), 'L', 0) as PatternClip
    expect(kick.type).toBe('pattern')
    expect(kick.steps.map((v, i) => (v ? i : -1)).filter((i) => i >= 0)).toEqual([0, 4, 8, 12])
    const clap = makeClip(sample('oneshot', 'clap'), 'L', 0) as PatternClip
    expect(clap.steps.map((v, i) => (v ? i : -1)).filter((i) => i >= 0)).toEqual([4, 12])
  })

  it('duplicates a selection right after itself', () => {
    const a = makeClip(sample('loop', 'top', 2), 'L1', 16)
    const b = makeClip(sample('loop', 'hat', 1), 'L2', 20)  // span 16..24
    const copies = duplicateClips([a, b])
    expect(copies.map((c) => c.start)).toEqual([24, 28])
    expect(copies.map((c) => c.laneId)).toEqual(['L1', 'L2'])
    expect(new Set([...copies, a, b].map((c) => c.id)).size).toBe(4)
    // Duplicating a 16-beat section that the clips don't fill: the copy follows the section.
    expect(duplicateClips([a, b], 16).map((c) => c.start)).toEqual([32, 36])
  })

  it('selects clips overlapping a section', () => {
    const clips = [makeClip(sample('loop', 'top', 2), 'L', 0), makeClip(sample('loop', 'top', 2), 'L', 8), makeClip(sample('loop', 'top', 2), 'L', 16)]
    expect(clipsInRange(clips, 8, 16).map((c) => c.start)).toEqual([8])
    expect(clipsInRange(clips, 4, 17).map((c) => c.start)).toEqual([0, 8, 16])
  })

  it('resizes patterns by repeating them and builds presets per bar', () => {
    const one = presetSteps('offbeat', 1)
    const two = resizePattern(one, 2)
    expect(two).toHaveLength(32)
    expect(two.slice(16)).toEqual(one)
    expect(resizePattern(two, 1)).toEqual(one)
    expect(presetSteps('four', 2).filter(Boolean)).toHaveLength(8)
  })

  it('formats positions as bar.beat.16th and names markers', () => {
    expect(formatPosition(0)).toBe('1.1.1')
    expect(formatPosition(4.75)).toBe('2.1.4')
    expect(formatPosition(767)).toBe('192.4.1')
    expect(nextMarkerName([])).toBe('Intro')
  })

  it('round-trips through JSON unchanged (save → reopen gives an identical project)', () => {
    const p = newProject('Round trip', 124)
    p.clips.push(makeClip(sample('loop', 'top', 4), p.lanes[5].id, 32), makeClip(sample('oneshot', 'kick'), p.lanes[0].id, 0))
    p.markers.push({ id: 'm1', name: 'Drop', start: 64, end: 128, color: '#db2777' })
    p.loop = { start: 64, end: 96, enabled: true }
    p.lanes[0].bus = true
    p.drumBus = { thresholdDb: -13.8, ratio: 2, kneeDb: 6, attackMs: 10, releaseBeats: 0.25, makeupDb: 2 }
    const back = parseProject(serializeProject(p))
    expect({ ...back, updatedAt: '' }).toEqual({ ...p, updatedAt: '' })
    expect(() => parseProject('{"format":"other"}')).toThrow()
  })

  it('opens a project saved before Disco Hits were Drop Hits in the new names', () => {
    const p = newProject('Old hits', 124)
    p.lanes[0].name = 'Disco Hit'
    p.lanes[1].name = 'Disco Hit 2'
    const hit = { ...sample('oneshot', 'disco_hit'), rel_path: 'Disco Hits/brass-hit-f.wav', source_code: 'Disco Hits' }
    p.clips.push(makeClip(hit, p.lanes[0].id, 0), makeClip(sample('oneshot', 'kick'), p.lanes[2].id, 0))
    const old = JSON.parse(serializeProject(p))
    old.generation = { picks: { disco: hit }, zips: ['S0001', 'Disco Hits'], choices: ['disco hit Brass Hit F on every drop', 'kick: four on the floor'] }
    delete old.genre
    const back = parseProject(JSON.stringify(old))
    expect(back.genre).toBe('house')  // from before genres
    expect(parseProject(serializeProject(newProject('Organic', 120, 'organic'))).genre).toBe('organic')
    expect(back.lanes.slice(0, 3).map((l) => l.name)).toEqual(['Drop Hit', 'Drop Hit 2', p.lanes[2].name])
    expect(back.clips.map((c) => c.sample.relPath)).toEqual(['Drop Hits/brass-hit-f.wav', p.clips[1].sample.relPath])
    expect(back.generation?.picks.disco).toMatchObject({ rel_path: 'Drop Hits/brass-hit-f.wav', source_code: 'Drop Hits' })
    expect(back.generation?.zips).toEqual(['S0001', 'Drop Hits'])
    expect(back.generation?.choices).toEqual(['drop hit Brass Hit F on every drop', 'kick: four on the floor'])
  })

  it('opens a track made with a piano without it: no Piano lane, clips or rules', () => {
    const p = newProject('Old piano', 124)
    const kick = makeClip(sample('oneshot', 'kick'), p.lanes[0].id, 0)
    const old = JSON.parse(serializeProject(p))
    old.lanes.push({ ...p.lanes[1], id: 'piano-lane', name: 'Piano', plate: true })
    const render = { role: 'piano', preset: '/p/Grand.SerumPreset', presetName: 'Grand', midiId: -5, midiName: 'Piano', transpose: 0 }
    old.clips = [kick, { ...makeClip(sample('loop', 'melodic', 4), 'piano-lane', 0), bass: render }]
    old.generation = { piano: { kind: 'loop' }, rules: { keys: 'piano', pianoKind: 'loop', pianoPreset: '/p/Grand.SerumPreset', pianoSeed: 3, lead: 'piano', stabs: true },
      choices: ['a piano loop on Am, through Grand', 'the piano: whole in the drops, carrying the big breakdown, announcing the drops', 'kick: four on the floor'] }
    const back = parseProject(JSON.stringify(old))
    expect(back.lanes.some((l) => l.name === 'Piano')).toBe(false)
    expect(back.clips.map((c) => c.id)).toEqual([kick.id])
    expect(back.generation).not.toHaveProperty('piano')
    expect(back.generation?.rules).toEqual({ lead: null, stabs: true })
    expect(back.generation?.choices).toEqual(['kick: four on the floor'])
  })
})

describe('undo history', () => {
  beforeEach(() => useProject.getState().load(newProject('t', 124), null))

  it('undoes and redoes edits', () => {
    const { edit } = useProject.getState()
    edit('Add marker', (d) => {
      d.markers.push({ id: 'm', name: 'Intro', start: 0, end: 16, color: '#000' })
    })
    edit('Rename', (d) => {
      d.markers[0].name = 'Drop'
    })
    expect(useProject.getState().project.markers[0].name).toBe('Drop')
    useProject.getState().undo()
    expect(useProject.getState().project.markers[0].name).toBe('Intro')
    useProject.getState().undo()
    expect(useProject.getState().project.markers).toHaveLength(0)
    useProject.getState().redo()
    useProject.getState().redo()
    expect(useProject.getState().project.markers[0].name).toBe('Drop')
    expect(useProject.getState().dirty).toBe(true)
  })

  it('keeps at least 100 steps and drops redo after a new edit', () => {
    const { edit } = useProject.getState()
    for (let i = 0; i < 150; i++) {
      edit('len', (d) => {
        d.lengthBars = 100 + i
      })
    }
    for (let i = 0; i < 120; i++) useProject.getState().undo()
    expect(useProject.getState().project.lengthBars).toBe(129)
    useProject.getState().edit('other', (d) => {
      d.metronome = true
    })
    expect(useProject.getState().future).toHaveLength(0)
  })

  it('merges consecutive fader moves into one step', () => {
    const { edit } = useProject.getState()
    const id = useProject.getState().project.lanes[0].id
    for (const v of [-1, -2, -3, -6]) {
      edit('Lane volume', (d) => {
        d.lanes.find((l) => l.id === id)!.volumeDb = v
      }, { coalesce: `vol-${id}` })
    }
    expect(useProject.getState().past).toHaveLength(1)
    useProject.getState().undo()
    expect(useProject.getState().project.lanes[0].volumeDb).toBe(0)
  })

  it('drops selections of deleted clips', () => {
    const clip = makeClip(sample('loop', 'top', 2), useProject.getState().project.lanes[0].id, 0)
    useProject.getState().edit('add', (d) => {
      d.clips.push(clip)
    })
    useProject.getState().select([clip.id])
    useProject.getState().openEditor(clip.id)
    useProject.getState().undo()
    expect(useProject.getState().selection).toEqual([])
    expect(useProject.getState().editingClip).toBeNull()
  })
})

describe('project files', () => {
  it('saves under the project name, renames with it, and never overwrites another project', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'dv-proj-'))
    const a = await writeProjectFile(lib, null, 'Song', '{"format":"drumvault-project","name":"Song"}')
    expect(a).toBe('Song.dvproj')
    const b = await writeProjectFile(lib, null, 'Song', '{"format":"drumvault-project","name":"Song"}')
    expect(b).toBe('Song 2.dvproj')
    const renamed = await writeProjectFile(lib, b, 'Night: mix', '{"name":"Night: mix"}')
    expect(renamed).toBe('Night- mix.dvproj')
    const dir = join(lib, '.drumvault', 'projects')
    expect(readdirSync(dir).sort()).toEqual(['Night- mix.dvproj', 'Song.dvproj'])
    expect(await readProjectFile(lib, 'Song.dvproj')).toContain('"Song"')
    expect((await listProjects(lib)).map((p) => p.name).sort()).toEqual(['Night: mix', 'Song'])
    await expect(readProjectFile(lib, '../x.dvproj')).rejects.toThrow()
    expect(projectFileName('  ')).toBe('Untitled.dvproj')
  })

  it('lists each saved track with its genre (from before genres: house)', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'dv-proj-'))
    await writeProjectFile(lib, null, 'Old', '{"format":"drumvault-project","name":"Old"}')
    await writeProjectFile(lib, null, 'Deep', '{"format":"drumvault-project","name":"Deep","genre":"organic"}')
    await writeProjectFile(lib, null, 'Odd', '{"format":"drumvault-project","name":"Odd","genre":"polka"}')
    const by = Object.fromEntries((await listProjects(lib)).map((p) => [p.name, p.genre]))
    expect(by).toEqual({ Old: 'house', Deep: 'organic', Odd: 'house' })
  })

  it('takes saves of one project at the same time (autosave during a save): the last one wins, no temp files left', async () => {
    const lib = mkdtempSync(join(tmpdir(), 'dv-proj-'))
    const first = await writeProjectFile(lib, null, 'Generated 10', '{"v":0}')
    const saves = Array.from({ length: 8 }, (_, i) => writeProjectFile(lib, first, 'Generated 10', `{"v":${i + 1}}`))
    expect(await Promise.all(saves)).toEqual(Array(8).fill('Generated 10.dvproj'))
    expect(readdirSync(join(lib, '.drumvault', 'projects'))).toEqual(['Generated 10.dvproj'])
    expect(await readProjectFile(lib, first)).toMatch(/^\{"v":[1-8]\}$/)
  })
})

describe('moving the sound inside a clip', () => {
  const sample = (kind: 'loop' | 'oneshot', bars: number | null) => ({
    id: 1, rel_path: 'x.wav', name: 'x', kind, category: 'fill', bpm: 124, bars, body_bars: null, key_label: null,
    key_camelot: null, duration_s: 1, channels: 2, favorite: 0, rating: null, tags: null, zip_id: 1, source_code: 'S0001',
  }) as SampleListItem

  it('rotates an audio clip\'s loop a beat at a time, wrapping, without moving the clip', () => {
    const c = makeClip(sample('loop', 1), 'l', 8)
    const right = shiftContent(c, 1)
    expect(right.type === 'audio' && right.trimBeats).toBe(3)   // - - O -  ->  - - - O
    expect(right.start).toBe(8)
    expect(right.length).toBe(c.length)
    expect(contentShift(right as never)).toBe(1)
    const back = shiftContent(shiftContent(right, -1), -1)
    expect(back.type === 'audio' && back.trimBeats).toBe(1)
    expect(contentShift(back as never)).toBe(-1)
    expect(shiftContent(c, 4)).toEqual(c)                       // a whole loop round
  })

  it('rotates a pattern clip\'s steps by a beat', () => {
    const c = makeClip(sample('oneshot', null), 'l', 0) as PatternClip
    const p = { ...c, steps: c.steps.map((_, i) => (i === 8 ? 3 : 0)) } as PatternClip
    const r = shiftContent(p, 1) as PatternClip
    expect(r.steps.indexOf(3)).toBe(12)
    expect((shiftContent(p, -3) as PatternClip).steps.indexOf(3)).toBe(12)
  })
})

describe('clip commands: split, paste, replace', () => {
  const sample = (kind: 'loop' | 'oneshot', bars: number | null, rel = 'x.wav') => ({
    id: 1, rel_path: rel, name: rel, kind, category: kind === 'loop' ? 'top' : 'kick', bpm: 124, bars, body_bars: null,
    key_label: null, key_camelot: null, duration_s: 1, channels: 2, favorite: 0, rating: null, tags: null, zip_id: 1, source_code: 'S0001',
  }) as SampleListItem

  it('splits an audio clip so the right part carries on in the loop, fades staying at the edges', () => {
    const c = { ...makeClip(sample('loop', 2), 'l', 8), length: 16, fadeIn: 2, fadeOut: 3 }
    const [a, b] = splitClip(c, 14)!
    expect([a.start, a.length, b.start, b.length]).toEqual([8, 6, 14, 10])
    expect(b.type === 'audio' && b.trimBeats).toBe(6)                       // 6 beats into the 8-beat loop
    expect([a.fadeIn, a.fadeOut, b.fadeIn, b.fadeOut]).toEqual([2, undefined, undefined, 3])
    expect(splitClip(c, 8)).toBeNull()
    expect(splitClip(c, 24)).toBeNull()
    const [, c2] = splitClip({ ...c, trimBeats: 4 } as typeof c, 14)!
    expect(c2.type === 'audio' && c2.trimBeats).toBe(2)                      // (4 + 6) mod 8
  })

  it('splits a pattern clip so its steps continue where they were', () => {
    const c = makeClip(sample('oneshot', null), 'l', 0) as PatternClip
    const p = { ...c, steps: c.steps.map((_, i) => (i === 6 ? 3 : 0)) } as PatternClip
    const [, b] = splitClip(p, 1) as [PatternClip, PatternClip]
    expect(b.steps.indexOf(3)).toBe(2)                                      // 16th 6 is 2 steps after beat 1
  })

  it('pastes copies with the earliest at the target, on their lanes or the first one', () => {
    const a = { ...makeClip(sample('loop', 1), 'L1', 4) }
    const b = { ...makeClip(sample('loop', 1), 'gone', 12) }
    const out = pasteClips([a, b], 32, ['L1', 'L2'], 'L1')
    expect(out.map((c) => [c.laneId, c.start])).toEqual([['L1', 32], ['L1', 40]])
    expect(out[0].id).not.toBe(a.id)
  })

  it('replaces a sample only with one of the same kind, keeping place and length', () => {
    const loop = makeClip(sample('loop', 2), 'l', 4)
    const shot = makeClip(sample('oneshot', null), 'l', 0)
    const other = sampleRef(sample('loop', 1, 'y.wav'))
    expect(canReplace(loop, other)).toBe(true)
    expect(canReplace(shot, other)).toBe(false)
    const r = replaceSample({ ...loop, trimBeats: 6 } as typeof loop, other)
    expect([r.sample.relPath, r.start, r.length]).toEqual(['y.wav', 4, 8])
    expect(r.type === 'audio' && r.trimBeats).toBe(2)                        // wraps to the 4-beat loop
  })
})
