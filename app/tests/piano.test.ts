import { describe, expect, it } from 'vitest'
import { chordAt, chordName, chordOf, chordTones, followBass, generatePiano, learnPiano, minorTonic, PIANO_FLOOR, pianoMidi, rightHand, SOUL_PARTS, soulful, type PianoPart } from '../src/generate/piano'
import { Rng } from '../src/generate/rng'
import type { MidiItem } from '../src/types/api'

type N = [number, number, number, number]
const midi = (id: number, name: string, bars: number, notes: N[], key: string | null = null): MidiItem => ({
  id, file_name: `${name}.mid`, name, rel_path: `MIDI/Piano/${name}.mid`, role: 'piano', bars, key_label: key, key_camelot: null,
  notes, favorite: 0, source: null, source_code: null,
})
const chord = (at: number, len: number, pitches: number[], v = 100): N[] => pitches.map((p) => [at, len, p, v])

// A house piano loop: Am7 on the offbeats of every bar (A C E G), a pickup single note.
const LOOP = midi(1, 'Organ Loop', 2, [0, 1].flatMap((b) => [
  ...chord(b * 4 + 0.5, 0.4, [57, 60, 64, 67]), ...chord(b * 4 + 1.5, 0.4, [57, 60, 64, 67]),
  ...chord(b * 4 + 2.5, 0.4, [57, 60, 64, 67]), ...chord(b * 4 + 3.5, 0.25, [57, 60, 64, 67]),
]), 'Am')
// A progression: Am, F, C, G (a bar each), on the 1 and the "and" of 2.
const TRIADS = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]]
const PROG = midi(2, 'Piano Chords', 4, TRIADS.flatMap((t, b) => [...chord(b * 4, 1.25, t), ...chord(b * 4 + 1.5, 2, t)]))

describe('Piano (SCOPE.md §6.9a)', () => {
  it('reads chords from their notes, rootless and inverted too', () => {
    expect(chordOf([57, 60, 64, 67])).toEqual({ root: 9, quality: 'min7' })
    expect(chordOf([53, 57, 60])).toEqual({ root: 5, quality: 'maj' })
    expect(chordOf([52, 55, 60])).toEqual({ root: 0, quality: 'maj' })       // C, first inversion
    expect(chordOf([60])).toBeNull()
    // The key from the notes (a major key counts from its relative minor): A minor's notes.
    expect(minorTonic(PROG.notes.map(([s, l, p, v]) => ({ s, l, p, v })), null)).toBe(9)
  })

  it('learns loops and progressions apart, with their chords relative to the key', () => {
    const m = learnPiano([LOOP, PROG])!
    const loop = m.examples.find((e) => e.kind === 'loop')!
    const prog = m.examples.find((e) => e.kind === 'progression')!
    expect(loop.bars).toBe(1)
    expect(loop.chords.map((c) => [c.root, c.quality])).toEqual([[0, 'min7']])
    expect(loop.rhythm.bars).toBe(1)
    expect(loop.rhythm.hits.map((h) => h.step)).toEqual([2, 6, 10, 14])
    expect(prog.bars).toBe(4)
    // i, VI, III, VII of A minor.
    expect(prog.chords.map((c) => [c.root, c.quality])).toEqual([[0, 'min'], [8, 'maj'], [3, 'maj'], [10, 'maj']])
    expect(m.shapes.get('min7')?.[0].shape).toEqual([0, 3, 7, 10])
    // Only the Piano tab's parts.
    expect(learnPiano([{ ...PROG, role: 'bass' }])).toBeNull()
  })

  it('writes a progression in the track key, each hit a chord of it, the same for the same seed', () => {
    const m = learnPiano([LOOP, PROG])!
    const p = generatePiano(m, new Rng(7), { key: 'Dm', kind: 'progression', source: 'library' })!
    expect(p.kind).toBe('progression')
    expect(p.bars % 4).toBe(0)
    expect(p.chords[0].root).toBe(0)
    // The example's Am made a richer minor chord on D.
    expect(chordName(p.chords[0], 'Dm')).toMatch(/^Dm(7|9|11)$/)
    // Every note is a tone of the chord sounding there (or of the one it pushes into).
    for (const [s, , pitch] of p.notes) {
      const ok = [chordAt(p.chords, p.bars, s), chordAt(p.chords, p.bars, s + 0.5)].some((c) => chordTones(c, 2).includes(pitch % 12))
      expect(ok).toBe(true)
    }
    expect(generatePiano(m, new Rng(7), { key: 'Dm', kind: 'progression', source: 'library' })).toEqual(p)
    // No key: no piano.
    expect(generatePiano(m, new Rng(7), { key: null })).toBeNull()
  })

  it('keeps a loop on the key: a minor chord on the minor tonic, in any key', () => {
    const m = learnPiano([LOOP])!
    const minor = generatePiano(m, new Rng(3), { key: 'Fm', source: 'library' })!
    expect(minor.kind).toBe('loop')
    expect(chordName(minor.chords[0], 'Fm')).toMatch(/^Fm(7|9)$/)
    const major = generatePiano(m, new Rng(3), { key: 'C', source: 'library' })!
    expect(chordName(major.chords[0], 'C')).toMatch(/^Am(7|9)$/)
    expect(pianoMidi(major, 'C').role).toBe('piano')
  })

  it('leaves the library\'s left hand out, and plays nothing under C3', () => {
    expect(rightHand([43, 55, 67, 70, 74])).toEqual([67, 70, 74])      // G2 and G3 under a Gm triad: the left hand
    expect(rightHand([57, 60, 64, 67])).toEqual([57, 60, 64, 67])
    // A progression played with a low left hand: the parts start at C3.
    const low = midi(3, 'Left Hand', 4, TRIADS.flatMap((t, b) => [...chord(b * 4, 1.5, [t[0] - 24, t[0] - 12, ...t]), ...chord(b * 4 + 2.5, 1, [t[0] - 24, ...t])]))
    const m = learnPiano([low])!
    expect(m.register).toBeGreaterThanOrEqual(PIANO_FLOOR)
    for (let seed = 1; seed <= 12; seed++) {
      const p = generatePiano(m, new Rng(seed), { key: 'Am' })!
      expect(Math.min(...p.notes.map((n) => n[2]))).toBeGreaterThanOrEqual(PIANO_FLOOR)
    }
  })

  it('takes soulful chords from its own vocabulary: minor-led, rich chords, riffs and progressions', () => {
    const m = learnPiano([LOOP, PROG])!
    const kinds = new Set<string>()
    for (let seed = 1; seed <= 30; seed++) {
      const p = generatePiano(m, new Rng(seed), { key: 'Am', source: 'soul' })!
      kinds.add(p.kind)
      // No plain triads; a riff starts every bar on the minor tonic's chord.
      for (const c of p.chords) expect(['min', 'maj'].includes(c.quality)).toBe(false)
      if (p.kind === 'loop') expect(chordAt(p.chords, p.bars, 0).root).toBe(0)
      for (const [s, , pitch] of p.notes) {
        const ok = [chordAt(p.chords, p.bars, s), chordAt(p.chords, p.bars, s + 0.5)].some((c) => chordTones(c, 9).includes(pitch % 12))
        expect(ok).toBe(true)
      }
    }
    expect(kinds).toEqual(new Set(['loop', 'progression']))
    expect(SOUL_PARTS.every((x) => x.kind === 'progression' || x.chords[0].root === 0)).toBe(true)
    // Without a library example of the kind asked for: the vocabulary's.
    expect(generatePiano(learnPiano([PROG])!, new Rng(1), { key: 'Am', kind: 'loop' })!.kind).toBe('loop')
    expect(chordName({ root: 10, quality: 'sus9' }, 'Am')).toBe('G9sus4')
    // A major chord on the minor tonic is made minor (the track's tonic is minor).
    for (let seed = 1; seed <= 5; seed++) expect(soulful(new Rng(seed), [{ at: 0, beats: 4, root: 0, quality: 'maj' }])[0].quality).toMatch(/^min(9|11)$/)
  })

  it('plays it: chords ring to the next hit, the top note loudest, spread by a few milliseconds', () => {
    const m = learnPiano([PROG])!
    const p = generatePiano(m, new Rng(5), { key: 'Am', source: 'library' })!
    const byHit = new Map<number, [number, number, number, number][]>()
    for (const n of p.notes) {
      const step = Math.round(n[0] * 4)
      byHit.set(step, [...(byHit.get(step) ?? []), n])
    }
    const steps = [...byHit.keys()].sort((a, b) => a - b)
    steps.forEach((step, i) => {
      const ns = [...byHit.get(step)!].sort((a, b) => a[2] - b[2])
      // Within 0.2 of a 16th of the grid (the groove moves it), spread upwards.
      for (const n of ns) expect(Math.abs(n[0] * 4 - step)).toBeLessThan(0.2)
      expect(ns.at(-1)![0]).toBeGreaterThan(ns[0][0])
      // The top note over the inner ones.
      expect(ns.at(-1)![3]).toBeGreaterThan(Math.max(...ns.slice(1, -1).map((n) => n[3]), 0))
      // It rings to (just before) the next hit: the example's 1.25-beat chord on the 1 holds to the "and" of 2.
      const next = (steps[i + 1] ?? p.bars * 16 + steps[0]) / 4
      expect(ns[0][0] + ns[0][1]).toBeLessThan(next)
      expect(ns[0][0] + ns[0][1]).toBeGreaterThan(Math.min(next - 0.1, ns[0][0] + 1.25))
    })
    // Not one velocity all through.
    expect(new Set(p.notes.map((n) => n[3])).size).toBeGreaterThan(3)
  })

  it('moves the bassline onto the chords of a progression, and fits a loop\'s third', () => {
    // A 1-bar line on A: root, octave, 5th.
    const line: N[] = [[0, 0.5, 45, 100], [1.5, 0.25, 57, 90], [3, 0.5, 52, 100]]
    const part: PianoPart = {
      kind: 'progression', bars: 4, notes: [],
      chords: [{ at: 0, beats: 4, root: 0, quality: 'min' }, { at: 4, beats: 4, root: 8, quality: 'maj' },
        { at: 8, beats: 4, root: 3, quality: 'maj' }, { at: 12, beats: 4, root: 10, quality: 'maj' }],
    }
    const b = followBass(line, 1, part, 'Am')
    expect(b.bars).toBe(4)
    const firsts = [0, 4, 8, 12].map((t) => b.notes.find((n) => n[0] === t)![2])
    expect(firsts).toEqual([45, 41, 48, 43])        // A, F (down), C (up), G (down)
    // Bar 2's octave and fifth are F's.
    expect(b.notes.filter((n) => n[0] >= 4 && n[0] < 8).map((n) => n[2])).toEqual([41, 53, 48])
    // Under a loop of a major chord the line keeps its notes, its minor third made major.
    const loop: PianoPart = { kind: 'loop', bars: 1, notes: [], chords: [{ at: 0, beats: 4, root: 3, quality: 'maj' }] }
    const minorThird: N[] = [[0, 0.5, 48, 100], [1, 0.5, 51, 100]]
    expect(followBass(minorThird, 1, loop, 'Am').notes.map((n) => n[2])).toEqual([48, 52])
  })
})
