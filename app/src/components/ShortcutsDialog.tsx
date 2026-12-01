import { Modal } from './ui'

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: 'Everywhere',
    rows: [['⌘1', 'Create'], ['⌘2 / ⌘3', 'Drums: Drumvault / Library'], ['⌘4', 'Sounds'], ['⌘,', 'Settings'], ['⌘O', 'Add zips'],
      ['⌘E', 'Export stems'], ['⌘/', 'This overview'], ['⌥-click a slider', 'Back to its default (a volume to 0 dB, pan to the centre, …); double-click too']],
  },
  {
    title: 'Library',
    rows: [['Click / Space', 'Play / stop the selected sample'], ['↑ / ↓', 'Previous / next sample, and play it'],
      ['Esc', 'Stop'], ['← / →', 'Move the sound of a loop, fill or FX a beat earlier / later'], ['F', 'Favourite'], ['1 – 5', 'Rate (again to clear)'], ['S', 'Find similar sounds'],
      ['⌘F', 'Search'], ['Drag a row', 'Drop the WAV into Finder or Logic'],
      ['⌘-click / ⇧-click / ⌘A', 'Select several samples (Esc clears)'], ['⌫', 'Delete the selected samples from the library'],
      ['Deleted → Enter', 'Restore the selected deleted samples']],
  },
  {
    title: 'Grid',
    rows: [['Space', 'Play / stop the drum stems'], ['M', 'Metronome on / off'],
      ['Drag the waveform', 'Move the stems against the grid (⇧: fine)'], ['← / →', 'Bar 1 ±1 ms (⇧: ±10 ms)'],
      ['Home', 'Playhead to bar 1'], ['Click the ruler', 'Play from there'], ['⌘-scroll / pinch', 'Zoom']],
  },
  {
    title: 'Create',
    rows: [['G', 'New track'], ['← / →', 'Previous / next track, then a new one (when no clips are selected)'],
      ['⌘S', 'Keep the track: it is saved (editing it by hand or exporting it keeps it too)'],
      ['1 – 9', 'Play from a section'], ['Space', 'Play / stop'], ['Home / Enter', 'Playhead to bar 1'], ['Click the ruler', 'Move the playhead'],
      ['Drag on the ruler', 'Set the loop region'], ['L', 'Loop on / off'],
      ['Click, ⇧-click, drag on empty space', 'Select clips'], ['⌘A', 'Select all'],
      ['Drag', 'Move / resize (snaps to the grid: finer when zoomed in, down to 16ths)'],
      ['⌥ while dragging', 'Snap 4× finer'], ['⌥ when clicking, then drag', 'Copy'],
      ['Drag a clip edge (bottom half)', 'Extend (repeats) / trim'], ['Drag a clip edge (top half)', 'Fade in / fade out'], ['R / ⌘D', 'Duplicate after the selection (or the selected section)'],
      ['⌘X / ⌘C / ⌘V', 'Cut / copy / paste clips (paste at the playhead\'s bar)'], ['S', 'Split the selected clips at the playhead'],
      ['Right-click', 'Clip, section and empty-space commands'],
      ['← / → (clips selected)', 'Nudge a bar (⌥: a beat)'], ['⇧← / ⇧→', 'Move the sound a beat inside its loop (the clip stays)'], ['⇧↑ / ⇧↓', 'Melodic clips an octave up / down (bass, pad, piano, strings, stabs)'], ['⌫', 'Delete'], ['⌘Z / ⇧⌘Z', 'Undo / redo'],
      ['Double-click a pattern', 'Step editor (click cycles full → medium → soft → off)'],
      ['Double-click a bass clip', 'Piano roll: edits change every clip of that bassline'],
      ['Drag in the top band', 'Add a section marker; click it to select its clips'],
      ['⇧-click a section marker', 'Add it to the selection; right-click to join the sections'],
      ['⌘-scroll / pinch', 'Zoom']],
  },
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={640}>
      <div className="space-y-5">
        {SECTIONS.map((s) => (
          <section key={s.title}>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint mb-1.5">{s.title}</h3>
            <table className="w-full text-[12.5px]">
              <tbody>
                {s.rows.map(([k, v]) => (
                  <tr key={k} className="border-b border-line/70 last:border-0">
                    <td className="py-1.5 pr-4 w-[44%]"><kbd className="font-mono text-[11.5px] rounded bg-raised px-1.5 py-0.5 text-accent">{k}</kbd></td>
                    <td className="py-1.5 text-muted">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </Modal>
  )
}
