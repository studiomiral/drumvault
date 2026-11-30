import { describe, expect, it } from 'vitest'
import { markersMidi, PPQ, stabNotes } from '../src/lib/midi'
import { newProject } from '../src/lib/project'
import type { PatternClip, Velocity } from '../src/types/project'

/** Minimal SMF reader: header + meta events of the first track. */
function parse(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const s = (o: number, n: number) => String.fromCharCode(...bytes.subarray(o, o + n))
  expect(s(0, 4)).toBe('MThd')
  const header = { format: v.getUint16(8), tracks: v.getUint16(10), ppq: v.getUint16(12) }
  expect(s(14, 4)).toBe('MTrk')
  const end = 22 + v.getUint32(18)
  expect(end).toBe(bytes.length)
  const events: { tick: number; type: number; data: Uint8Array }[] = []
  let o = 22
  let tick = 0
  const vlq = () => {
    let n = 0
    for (;;) {
      const b = bytes[o++]
      n = (n << 7) | (b & 0x7f)
      if (!(b & 0x80)) return n
    }
  }
  while (o < end) {
    tick += vlq()
    expect(bytes[o++]).toBe(0xff)
    const type = bytes[o++]
    const len = vlq()
    events.push({ tick, type, data: bytes.subarray(o, o + len) })
    o += len
  }
  return { header, events }
}

describe('markersMidi', () => {
  const markers = [
    { id: 'b', name: 'Drop', start: 64, end: 128, color: '' },
    { id: 'a', name: 'Intro', start: 0, end: 32, color: '' },
    { id: 'c', name: 'Outro', start: 700, end: 768, color: '' },
  ]

  it('writes tempo, 4/4 and the markers at their beats', () => {
    const { header, events } = parse(markersMidi(markers, 124, 0, 768, 'My Song'))
    expect(header).toEqual({ format: 0, tracks: 1, ppq: PPQ })
    const tempo = events.find((e) => e.type === 0x51)!
    expect((tempo.data[0] << 16) | (tempo.data[1] << 8) | tempo.data[2]).toBe(Math.round(60e6 / 124))
    expect([...events.find((e) => e.type === 0x58)!.data.slice(0, 2)]).toEqual([4, 2])
    const m = events.filter((e) => e.type === 0x06).map((e) => [e.tick / PPQ, new TextDecoder().decode(e.data)])
    expect(m).toEqual([[0, 'Intro'], [64, 'Drop'], [700, 'Outro']])
    expect(events.at(-1)).toMatchObject({ type: 0x2f, tick: 768 * PPQ })
    expect(new TextDecoder().decode(events[0].data)).toBe('My Song')
  })

  it('is relative to the export range', () => {
    const { events } = parse(markersMidi(markers, 124, 64, 128, 'x'))
    const m = events.filter((e) => e.type === 0x06).map((e) => [e.tick, new TextDecoder().decode(e.data)])
    expect(m).toEqual([[0, 'Drop']])
    expect(events.at(-1)!.tick).toBe(64 * PPQ)
  })
})

describe('stabNotes', () => {
  const sample = { relPath: 'Chord Stabs/organ Dm.wav', id: -1, name: 'organ', kind: 'oneshot', category: 'chord_stab', bars: null, durationS: 2 } as PatternClip['sample']
  const clip = (over: Partial<PatternClip> = {}): PatternClip => ({
    id: 'c', type: 'pattern', laneId: 'stab', start: 0, length: 8, gainDb: 0, patternBars: 2,
    steps: Array.from({ length: 32 }, (_, i) => ([2, 10, 18, 26].includes(i) ? 3 : 0) as Velocity), sample, ...over,
  })
  const project = (...clips: PatternClip[]) => ({ ...newProject('t', 120), clips })
  const hits = [{ rel_path: sample.relPath, key_label: 'Dm' }]

  it('plays a note per hit on the stab root as moved, the moved hit a tone up', () => {
    const bend = new Array(32).fill(0)
    bend[26] = 2
    const n = stabNotes(project(clip({ pitch: -2, bend })), 'stab', hits)
    expect(n.map((x) => [x.start, x.pitch, x.velocity])).toEqual([[0.5, 60, 100], [2.5, 60, 100], [4.5, 60, 100], [6.5, 62, 100]])
    // D (62) moved down a tone; each note rings until the next hit (the sample is 4 beats long at 120 BPM, the last at its own pitch).
    expect(n.map((x) => x.length)).toEqual([2, 2, 2, 4])
  })

  it('takes the gate, the groove and the softer steps, and only its own lane', () => {
    const offsets = new Array(16).fill(0)
    const gains = new Array(16).fill(0)
    offsets[2] = 0.2
    gains[10] = -6
    const steps = clip().steps.map((v, i) => (i === 10 ? 1 : v)) as Velocity[]
    const n = stabNotes(project(clip({ gate: 0.25, groove: { offsets, gains }, steps }), clip({ id: 'x', laneId: 'other' })), 'stab', [])
    expect(n).toHaveLength(4)
    expect(n[0]).toMatchObject({ start: 0.55, length: 0.25, pitch: 60 })
    expect(n[1].velocity).toBe(Math.round(100 * Math.sqrt(0.35 * 10 ** (-6 / 20))))
  })
})
