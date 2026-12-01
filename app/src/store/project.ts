// Arrange project state with command history (SCOPE.md §6.4: ⌘Z / ⇧⌘Z, ≥ 100 steps).
// Every edit goes through `edit()`, which records immer patches and their inverses; undo
// and redo replay them. Consecutive edits with the same `coalesce` key (fader drags,
// renames as you type) merge into one step.

import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from 'immer'
import { create } from 'zustand'
import { newProject } from '../lib/project'
import type { Project } from '../types/project'

enablePatches()

const HISTORY_LIMIT = 200
const COALESCE_MS = 1500

export interface Command {
  label: string
  patches: Patch[]
  inverse: Patch[]
  coalesce?: string
  at: number
}

export interface ProjectState {
  project: Project
  /** File name in the projects folder; null until first saved. */
  file: string | null
  dirty: boolean
  /**
   * A generation not kept yet (Create, SCOPE.md §6.6): it isn't saved until it's edited by hand,
   * starred (⌘S) or exported. Changes from the generator's modules keep it a scratch track.
   */
  scratch: boolean
  past: Command[]
  future: Command[]
  selection: string[]          // clip ids
  selectedMarker: string | null
  /** Every selected section marker (⇧-click adds one), the last clicked `selectedMarker`. */
  markerSelection: string[]
  editingClip: string | null   // pattern clip open in the step editor

  edit(label: string, recipe: (draft: Draft<Project>) => void, opts?: { coalesce?: string; keepScratch?: boolean }): void
  undo(): void
  redo(): void
  load(project: Project, file: string | null, opts?: { scratch?: boolean; past?: Command[]; future?: Command[] }): void
  /** Keep a scratch track: it's saved from now on. */
  keep(): void
  markSaved(file: string): void
  select(ids: string[]): void
  selectMarker(id: string | null): void
  /** ⇧-click: a section marker added to (or taken out of) the marker selection. */
  toggleMarker(id: string): void
  openEditor(id: string | null): void
}

export const useProject = create<ProjectState>((set, get) => ({
  project: newProject('Untitled', 124),
  file: null,
  dirty: false,
  scratch: false,
  past: [],
  future: [],
  selection: [],
  selectedMarker: null,
  markerSelection: [],
  editingClip: null,

  edit(label, recipe, opts = {}) {
    const { project, past } = get()
    const [next, patches, inverse] = produceWithPatches(project, recipe)
    if (!patches.length) return
    const now = Date.now()
    const last = past[past.length - 1]
    let history: Command[]
    if (opts.coalesce && last?.coalesce === opts.coalesce && now - last.at < COALESCE_MS) {
      history = [...past.slice(0, -1), {
        ...last, patches: [...last.patches, ...patches], inverse: [...inverse, ...last.inverse], at: now,
      }]
    } else {
      history = [...past, { label, patches, inverse, coalesce: opts.coalesce, at: now }].slice(-HISTORY_LIMIT)
    }
    set({ project: next, past: history, future: [], dirty: true, scratch: get().scratch && !!opts.keepScratch, ...prune(next, get()) })
  },

  undo() {
    const { past, future, project } = get()
    const cmd = past[past.length - 1]
    if (!cmd) return
    const next = applyPatches(project, cmd.inverse)
    set({ project: next, past: past.slice(0, -1), future: [...future, { ...cmd, coalesce: undefined }], dirty: true, ...prune(next, get()) })
  },

  redo() {
    const { past, future, project } = get()
    const cmd = future[future.length - 1]
    if (!cmd) return
    const next = applyPatches(project, cmd.patches)
    set({ project: next, future: future.slice(0, -1), past: [...past, { ...cmd, coalesce: undefined }], dirty: true, ...prune(next, get()) })
  },

  load(project, file, opts = {}) {
    set({
      project, file, dirty: false, scratch: !!opts.scratch, past: opts.past ?? [], future: opts.future ?? [],
      selection: [], selectedMarker: null, markerSelection: [], editingClip: null,
    })
  },

  keep() {
    if (get().scratch) set({ scratch: false, dirty: true })
  },

  markSaved(file) {
    set({ file, dirty: false })
  },

  select: (selection) => set({ selection, selectedMarker: null, markerSelection: [] }),
  selectMarker: (selectedMarker) => set({ selectedMarker, markerSelection: selectedMarker ? [selectedMarker] : [] }),
  toggleMarker: (id) => {
    const { markerSelection: was } = get()
    const markerSelection = was.includes(id) ? was.filter((x) => x !== id) : [...was, id]
    set({ markerSelection, selectedMarker: markerSelection.at(-1) ?? null })
  },
  openEditor: (editingClip) => set({ editingClip }),
}))

/** Drop selections that point at things that no longer exist. */
function prune(p: Project, s: ProjectState): Partial<ProjectState> {
  const ids = new Set(p.clips.map((c) => c.id))
  const selection = s.selection.filter((id) => ids.has(id))
  return {
    selection: selection.length === s.selection.length ? s.selection : selection,
    editingClip: s.editingClip && ids.has(s.editingClip) ? s.editingClip : null,
    selectedMarker: s.selectedMarker && p.markers.some((m) => m.id === s.selectedMarker) ? s.selectedMarker : null,
    markerSelection: s.markerSelection.every((id) => p.markers.some((m) => m.id === id))
      ? s.markerSelection : s.markerSelection.filter((id) => p.markers.some((m) => m.id === id)),
  }
}
