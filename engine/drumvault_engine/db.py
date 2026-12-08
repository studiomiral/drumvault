"""SQLite library index (SCOPE.md §5.12). The engine writes, the app reads."""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterator

SCHEMA_VERSION = 23

# Library folders renamed since libraries were made with them (old → new), moved when a library opens.
RENAMED_FOLDERS = {"Disco Hits": "Drop Hits"}

# A sample kind ("oneshot" | "loop" | "event"), several of them, or None for all.
Kinds = str | tuple[str, ...] | None

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS zips (
  id INTEGER PRIMARY KEY,
  source_code TEXT UNIQUE,
  file_name TEXT, file_sha1 TEXT UNIQUE, original_path TEXT,
  detected_bpm REAL, bpm_override REAL, bpm_source_stem TEXT,
  phase_samples INTEGER, grid_offset_override_ms REAL, tempo_confidence REAL,
  key_label TEXT, key_camelot TEXT, key_confidence REAL, key_override TEXT,
  status TEXT,
  reviewed INTEGER DEFAULT 0,
  warnings TEXT,
  processed_at TEXT, settings_hash TEXT,
  kind TEXT DEFAULT 'stems',        -- 'stems' (a zip of one track) | 'pack' (loose samples, v8)
  genre TEXT DEFAULT 'house'        -- config.GENRES (v21): its samples, stems and arrangement are of it too
);

CREATE TABLE IF NOT EXISTS stems (
  id INTEGER PRIMARY KEY,
  zip_id INTEGER REFERENCES zips(id) ON DELETE CASCADE,
  file_name TEXT, category TEXT, category_override TEXT,
  auto_classified INTEGER, duration_s REAL, sample_rate INTEGER, channels INTEGER,
  used_for TEXT
);

CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY,
  zip_id INTEGER REFERENCES zips(id) ON DELETE CASCADE,
  stem_id INTEGER REFERENCES stems(id) ON DELETE CASCADE,
  kind TEXT,
  category TEXT,
  rel_path TEXT UNIQUE,
  bpm REAL,
  bars INTEGER,
  body_bars INTEGER,
  key_label TEXT, key_camelot TEXT,
  duration_s REAL, sample_rate INTEGER, channels INTEGER,
  peak_db REAL, gain_applied_db REAL,
  source_offset_s REAL,
  fingerprint BLOB,
  favorite INTEGER DEFAULT 0, rating INTEGER, tags TEXT,
  shift_beats INTEGER DEFAULT 0,    -- loops/events: sound rotated this many beats later (v5)
  groove TEXT,                      -- loops: timing and accents per 16th, JSON (v7; '{}' = none found)
  shape TEXT,                       -- events: how it plays (events.shape) and the source bar its body ends on, JSON (v9)
  energy_db REAL,                   -- K-weighted energy, dB (LUFS + 10·log10 s): how loud it plays (v13)
  tone TEXT,                        -- JSON [24 dB]: power per arrangement band against the total, the EQ's measure (v14)
  punch_db REAL,                    -- K-weighted level (as LUFS) of its loudest 200 ms: how hard it hits (v15)
  created_at TEXT
);

-- Where each part plays in the zip's track, bar by bar (v7): the generator's structure templates.
CREATE TABLE IF NOT EXISTS arrangements (
  zip_id INTEGER PRIMARY KEY REFERENCES zips(id) ON DELETE CASCADE,
  bpm REAL, bars INTEGER,
  parts TEXT,                       -- JSON {part: "0122…"} (0 silent, 1 quiet/filtered, 2 full)
  detail TEXT,                      -- JSON {part: {db: [...], bright: [...]}} per bar: the producer's rides (v11)
  levels TEXT,                      -- JSON {parts: {part: LUFS in its full bars}, normalized, spectra: {part: [24 dB]}}: the producer's balance (v13) and tone (v14)
  created_at TEXT
);

-- Samples deleted from the library (schema v3): reprocessing the zip doesn't bring them back.
-- Their files wait in .drumvault/trash/<id>.wav (+ .json peaks) so they can be restored (v4).
CREATE TABLE IF NOT EXISTS removed_samples (
  id INTEGER PRIMARY KEY,
  zip_id INTEGER REFERENCES zips(id) ON DELETE CASCADE,
  stem_file TEXT, kind TEXT, bars INTEGER, source_offset_s REAL,
  sample TEXT,                      -- the sample row (JSON) to restore
  fingerprint BLOB,
  removed_at TEXT
);

-- MIDI files imported like zips (schema v6), copied into <Library>/MIDI/<Role>/.
CREATE TABLE IF NOT EXISTS midi_files (
  id INTEGER PRIMARY KEY,
  file_name TEXT, rel_path TEXT UNIQUE, original_path TEXT, file_sha1 TEXT UNIQUE,
  role TEXT,                        -- "bass" | "other" ("piano": removed in v23)
  bars INTEGER, key_label TEXT, key_camelot TEXT,
  notes TEXT,                       -- JSON [[start beats, length beats, pitch, velocity], ...]
  favorite INTEGER DEFAULT 0,
  source TEXT,                      -- the MIDI zip it came from ("83686"), null for loose files
  source_code TEXT,                 -- the processed stem zip of the same track (S0001), if any
  created_at TEXT,
  genre TEXT DEFAULT 'house'        -- config.GENRES (v21)
);

-- Drop hits (schema v10): one-shot stabs and brass hits for Generate, in <Library>/Drop Hits/ (Disco Hits/ before v20);
-- chord stabs (v12) the same way, in <Library>/Chord Stabs/.
CREATE TABLE IF NOT EXISTS hits (
  id INTEGER PRIMARY KEY,
  kind TEXT DEFAULT 'disco',        -- "disco" (a Drop Hits page sample) | "stab" (Chord Stabs) | "strings" (Strings) | "bass" (one-note samples on the Bass tab) | "ambience" ("drone": older, unused; "piano": removed in v23)
  file_name TEXT, rel_path TEXT UNIQUE, original_path TEXT, file_sha1 TEXT UNIQUE,
  key_label TEXT, key_camelot TEXT,
  key_source TEXT,                  -- "name" (in the file name) | "detected" (from the audio) | "manual"
  pitch_fix INTEGER DEFAULT 0,      -- semitones on top of the move into the track key (a wrong key fixed)
  duration_s REAL, sample_rate INTEGER, channels INTEGER, peak_db REAL,
  energy_db REAL,                   -- as samples.energy_db (v13)
  tone TEXT,                        -- as samples.tone (v14)
  punch_db REAL,                    -- as samples.punch_db (v16): the level a stab is set by, hit for hit
  voices INTEGER,                   -- how many notes it plays (v16): 1–2 a single note, 3 or more a chord
  tonal INTEGER,                    -- an Ambience texture (v18): 1 a tonal bed (always moved into the key), 0 noise (never), NULL unmeasured
  bpm REAL,                         -- an Ambience texture's tempo (v19): a loop with a rhythm, synced to the track; 0 none (no beat), NULL unchecked
  created_at TEXT,
  genre TEXT DEFAULT 'house'        -- config.GENRES (v21); an atmos cut from a zip: the zip's
);

-- Reference tracks (schema v17): finished tracks in <Library>/References/, each measured as a whole
-- mix (mixprofile.py). The pre-flight holds an export's masters against them.
CREATE TABLE IF NOT EXISTS reference_tracks (
  id INTEGER PRIMARY KEY,
  rel_path TEXT UNIQUE,             -- under <Library>/References/
  size INTEGER, mtime REAL,         -- the file as it was measured: changed, it is measured again
  bpm REAL, key_label TEXT,
  grid_confidence REAL,             -- how well its beats were found (tempo.py)
  profile TEXT,                     -- JSON, mixprofile.measure
  error TEXT,                       -- why it couldn't be measured (then no profile)
  analyzed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_samples_cat ON samples(kind, category);
CREATE INDEX IF NOT EXISTS idx_samples_key ON samples(key_label);
CREATE INDEX IF NOT EXISTS idx_samples_zip ON samples(zip_id);
CREATE INDEX IF NOT EXISTS idx_stems_zip ON stems(zip_id);
CREATE INDEX IF NOT EXISTS idx_removed_zip ON removed_samples(zip_id);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def library_dir(library: Path | str) -> Path:
    return Path(library) / ".drumvault"


def db_path(library: Path | str) -> Path:
    return library_dir(library) / "library.sqlite"


class LibraryDB:
    def __init__(self, library: Path | str):
        self.library = Path(library)
        path = db_path(self.library)
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self.conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.conn.execute("PRAGMA busy_timeout=5000")
        self.conn.executescript(SCHEMA)
        row = self.conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        before = int(row["value"]) if row else SCHEMA_VERSION
        self._migrate()
        if before < 22:
            # v22: events moved in the Library ("Move sound") kept the body of where they were
            # cut, so a fill moved a bar later was placed a bar into the drop. Measured again
            # (body and shape) by analyze_library.
            self.conn.execute("UPDATE samples SET shape = NULL WHERE kind = 'event' AND COALESCE(shift_beats, 0) != 0")
        if before < 23:
            self._drop_piano()
        self._rename_folders()
        self.conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)",
                          (str(SCHEMA_VERSION),))

    def _migrate(self) -> None:
        """Columns added after a library was created (CREATE TABLE IF NOT EXISTS keeps old tables)."""
        cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(samples)")}
        if "body_bars" not in cols:  # v2: event body length (filled on the next reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN body_bars INTEGER")
        if "shift_beats" not in cols:  # v5: "Move sound" in the Library
            self.conn.execute("ALTER TABLE samples ADD COLUMN shift_beats INTEGER DEFAULT 0")
        if "groove" not in cols:  # v7: loop grooves (filled by analyze_library or a reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN groove TEXT")
        if "shape" not in cols:  # v9: event shapes (filled by analyze_library or a reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN shape TEXT")
        if "energy_db" not in cols:  # v13: loudness (filled by analyze_library or a reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN energy_db REAL")
        if "tone" not in cols:  # v14: tone for the EQ (filled by analyze_library or a reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN tone TEXT")
        if "punch_db" not in cols:  # v15: punch for the balance (filled by analyze_library or a reprocess)
            self.conn.execute("ALTER TABLE samples ADD COLUMN punch_db REAL")
        removed_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(removed_samples)")}
        for col, typ in (("sample", "TEXT"), ("fingerprint", "BLOB"), ("removed_at", "TEXT")):
            if col not in removed_cols:  # v4: restorable deleted samples
                self.conn.execute(f"ALTER TABLE removed_samples ADD COLUMN {col} {typ}")
        midi_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(midi_files)")}
        for col in ("source", "source_code"):
            if col not in midi_cols:  # v6 libraries from before MIDI zips
                self.conn.execute(f"ALTER TABLE midi_files ADD COLUMN {col} TEXT")
        zip_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(zips)")}
        if "reviewed" not in zip_cols:  # v2: "Mark as reviewed" survives reprocessing
            self.conn.execute("ALTER TABLE zips ADD COLUMN reviewed INTEGER DEFAULT 0")
        if "kind" not in zip_cols:  # v8: packs of loose samples
            self.conn.execute("ALTER TABLE zips ADD COLUMN kind TEXT DEFAULT 'stems'")
        # v21: genres. Everything from before is house (the default fills the rows already there).
        for table, cols in (("zips", zip_cols), ("midi_files", midi_cols)):
            if "genre" not in cols:
                self.conn.execute(f"ALTER TABLE {table} ADD COLUMN genre TEXT DEFAULT 'house'")
        arr_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(arrangements)")}
        if "detail" not in arr_cols:  # v11: rides, bar by bar (measured again by analyze_library)
            self.conn.execute("ALTER TABLE arrangements ADD COLUMN detail TEXT")
        if "levels" not in arr_cols:  # v13: the producer's balance (measured again by analyze_library)
            self.conn.execute("ALTER TABLE arrangements ADD COLUMN levels TEXT")
        hit_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(hits)")}
        if "kind" not in hit_cols:  # v12: chord stabs beside drop hits
            self.conn.execute("ALTER TABLE hits ADD COLUMN kind TEXT DEFAULT 'disco'")
        if "energy_db" not in hit_cols:  # v13: loudness (filled by analyze_library)
            self.conn.execute("ALTER TABLE hits ADD COLUMN energy_db REAL")
        if "tone" not in hit_cols:  # v14: tone (filled by analyze_library)
            self.conn.execute("ALTER TABLE hits ADD COLUMN tone TEXT")
        if "punch_db" not in hit_cols:  # v16: punch and voices (filled by analyze_library)
            self.conn.execute("ALTER TABLE hits ADD COLUMN punch_db REAL")
        if "voices" not in hit_cols:
            self.conn.execute("ALTER TABLE hits ADD COLUMN voices INTEGER")
        if "tonal" not in hit_cols:  # v18: tonal beds and noise on the Ambience page (filled by analyze_library)
            self.conn.execute("ALTER TABLE hits ADD COLUMN tonal INTEGER")
        if "bpm" not in hit_cols:  # v19: textures with a rhythm, synced to the track (filled by analyze_library)
            self.conn.execute("ALTER TABLE hits ADD COLUMN bpm REAL")
        if "genre" not in hit_cols:  # v21: genres, everything from before house
            self.conn.execute("ALTER TABLE hits ADD COLUMN genre TEXT DEFAULT 'house'")

    def _drop_piano(self) -> None:
        """v23: the piano was removed (Generate plays stabs or a music loop). The Piano tab's MIDI and
        one-shots go, file and row, with the piano renders; their folders too once empty."""
        import shutil
        with self._lock:
            rows = [*self.conn.execute("SELECT rel_path FROM midi_files WHERE role = 'piano'"),
                    *self.conn.execute("SELECT rel_path FROM hits WHERE kind = 'piano'")]
            for r in rows:
                if r["rel_path"] and ".." not in PurePosixPath(r["rel_path"]).parts:
                    (self.library / r["rel_path"]).unlink(missing_ok=True)
            self.conn.execute("DELETE FROM midi_files WHERE role = 'piano'")
            self.conn.execute("DELETE FROM hits WHERE kind = 'piano'")
        shutil.rmtree(library_dir(self.library) / "piano", ignore_errors=True)
        for folder in ("MIDI/Piano", "Piano Samples"):
            try:
                (self.library / folder).rmdir()
            except OSError:
                pass

    def _rename_folders(self) -> None:
        """Library folders renamed (v20: Disco Hits → Drop Hits): every file moves to the new folder (as
        "name-2.wav" when its name is taken there) and its row with it; a row whose file is gone too."""
        for old, new in RENAMED_FOLDERS.items():
            src, dst = self.library / old, self.library / new
            moved: dict[str, str] = {}
            if src.is_dir():
                dst.mkdir(exist_ok=True)
                for f in sorted(src.iterdir()):
                    to, k = dst / f.name, 1
                    while to.exists():
                        k += 1
                        to = dst / f"{f.stem}-{k}{f.suffix}"
                    f.rename(to)
                    moved[f"{old}/{f.name}"] = f"{new}/{to.name}"
                try:
                    src.rmdir()
                except OSError:
                    pass
            with self._lock:
                for r in self.conn.execute("SELECT id, rel_path FROM hits WHERE substr(rel_path, 1, ?) = ?",
                                           (len(old) + 1, f"{old}/")).fetchall():
                    rel = base = moved.get(r["rel_path"], new + r["rel_path"][len(old):])
                    k = 1
                    while self.conn.execute("SELECT 1 FROM hits WHERE rel_path = ?", (rel,)).fetchone():
                        k += 1  # the new path is another hit's (only a row whose file is gone gets here)
                        b = PurePosixPath(base)
                        rel = str(b.with_name(f"{b.stem}-{k}{b.suffix}"))
                    self.conn.execute("UPDATE hits SET rel_path = ? WHERE id = ?", (rel, r["id"]))

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "LibraryDB":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                yield self.conn
            except BaseException:
                self.conn.execute("ROLLBACK")
                raise
            else:
                self.conn.execute("COMMIT")

    # ---- helpers -----------------------------------------------------------
    def _insert(self, table: str, fields: dict[str, Any]) -> int:
        cols = ", ".join(fields)
        qs = ", ".join("?" for _ in fields)
        cur = self.conn.execute(f"INSERT INTO {table} ({cols}) VALUES ({qs})", list(fields.values()))
        return int(cur.lastrowid)

    def _update(self, table: str, row_id: int, fields: dict[str, Any]) -> None:
        if not fields:
            return
        sets = ", ".join(f"{k} = ?" for k in fields)
        self.conn.execute(f"UPDATE {table} SET {sets} WHERE id = ?", [*fields.values(), row_id])

    # ---- zips --------------------------------------------------------------
    def find_zip_by_sha1(self, sha1: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM zips WHERE file_sha1 = ?", (sha1,)).fetchone()

    def get_zip(self, zip_id: int) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM zips WHERE id = ?", (zip_id,)).fetchone()

    def list_zips(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM zips ORDER BY id").fetchall()

    def next_source_number(self, prefix: str = "S") -> int:
        """Zips are S0001…, packs of loose samples P0001…."""
        row = self.conn.execute(
            "SELECT MAX(CAST(SUBSTR(source_code, 2) AS INTEGER)) FROM zips WHERE source_code LIKE ?",
            (f"{prefix}%",)).fetchone()
        return int(row[0] or 0) + 1

    def insert_zip(self, **fields: Any) -> int:
        with self._lock:
            return self._insert("zips", fields)

    def update_zip(self, zip_id: int, **fields: Any) -> None:
        if "warnings" in fields and not isinstance(fields["warnings"], (str, type(None))):
            fields["warnings"] = json.dumps(fields["warnings"])
        with self._lock:
            self._update("zips", zip_id, fields)

    def mark_reviewed(self, zip_id: int) -> bool:
        """The user checked a needs-review zip: it counts as done, now and after reprocessing."""
        with self._lock:
            if self.get_zip(zip_id) is None:
                return False
            self.conn.execute("UPDATE zips SET reviewed = 1, status = CASE WHEN status = 'needs_review' "
                              "THEN 'done' ELSE status END WHERE id = ?", (zip_id,))
        return True

    def delete_zip_rows(self, zip_id: int) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM zips WHERE id = ?", (zip_id,))

    # ---- stems -------------------------------------------------------------
    def stems_for_zip(self, zip_id: int) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM stems WHERE zip_id = ? ORDER BY id", (zip_id,)).fetchall()

    def insert_stem(self, **fields: Any) -> int:
        if "used_for" in fields and not isinstance(fields["used_for"], str):
            fields["used_for"] = json.dumps(fields["used_for"])
        return self._insert("stems", fields)

    def update_stem(self, stem_id: int, **fields: Any) -> None:
        if "used_for" in fields and not isinstance(fields["used_for"], str):
            fields["used_for"] = json.dumps(fields["used_for"])
        self._update("stems", stem_id, fields)

    def delete_stems(self, zip_id: int) -> None:
        self.conn.execute("DELETE FROM stems WHERE zip_id = ?", (zip_id,))

    # ---- samples -----------------------------------------------------------
    def samples_for_zip(self, zip_id: int, kind: Kinds = None) -> list[sqlite3.Row]:
        sql, args = _kind_filter(kind)
        return self.conn.execute(f"SELECT * FROM samples WHERE zip_id = ?{sql} ORDER BY id",
                                 (zip_id, *args)).fetchall()

    def all_samples(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM samples ORDER BY id").fetchall()

    def insert_sample(self, **fields: Any) -> int:
        return self._insert("samples", fields)

    def set_sample_meta(self, sample_id: int, favorite: bool | None = None, rating: int | None = None,
                        tags: str | None = None) -> bool:
        fields: dict[str, Any] = {}
        if favorite is not None:
            fields["favorite"] = int(favorite)
        if rating is not None:
            fields["rating"] = rating or None
        if tags is not None:
            fields["tags"] = tags.strip() or None
        with self._lock:
            if self.conn.execute("SELECT 1 FROM samples WHERE id = ?", (sample_id,)).fetchone() is None:
                return False
            self._update("samples", sample_id, fields)
        return True

    def get_sample(self, sample_id: int) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM samples WHERE id = ?", (sample_id,)).fetchone()

    # ---- MIDI ----------------------------------------------------------------
    def midi_by_sha1(self, sha1: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM midi_files WHERE file_sha1 = ?", (sha1,)).fetchone()

    def get_midi(self, midi_id: int) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM midi_files WHERE id = ?", (midi_id,)).fetchone()

    def insert_midi(self, **fields: Any) -> int:
        with self._lock:
            return self._insert("midi_files", fields)

    def update_midi(self, midi_id: int, **fields: Any) -> None:
        with self._lock:
            self._update("midi_files", midi_id, fields)

    def delete_midi(self, midi_id: int) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM midi_files WHERE id = ?", (midi_id,))

    def hit_by_sha1(self, sha1: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM hits WHERE file_sha1 = ?", (sha1,)).fetchone()

    def get_hit(self, hit_id: int) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM hits WHERE id = ?", (hit_id,)).fetchone()

    def list_hits(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM hits ORDER BY id").fetchall()

    def insert_hit(self, **fields: Any) -> int:
        with self._lock:
            return self._insert("hits", fields)

    def update_hit(self, hit_id: int, **fields: Any) -> None:
        with self._lock:
            self._update("hits", hit_id, fields)

    def delete_hit(self, hit_id: int) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM hits WHERE id = ?", (hit_id,))

    def hit_by_path(self, rel_path: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM hits WHERE rel_path = ?", (rel_path,)).fetchone()

    def hit_path_taken(self, rel_path: str) -> bool:
        return self.conn.execute("SELECT 1 FROM hits WHERE rel_path = ?", (rel_path,)).fetchone() is not None

    def midi_path_taken(self, rel_path: str) -> bool:
        return self.conn.execute("SELECT 1 FROM midi_files WHERE rel_path = ?", (rel_path,)).fetchone() is not None

    # ---- reference tracks ---------------------------------------------------
    def list_references(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM reference_tracks ORDER BY rel_path COLLATE NOCASE").fetchall()

    def set_reference(self, rel_path: str, **fields: Any) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM reference_tracks WHERE rel_path = ?", (rel_path,))
            self._insert("reference_tracks", {"rel_path": rel_path, "analyzed_at": now_iso(), **fields})

    def delete_reference(self, rel_path: str) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM reference_tracks WHERE rel_path = ?", (rel_path,))

    def loops_without_groove(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT id, rel_path, bpm FROM samples WHERE kind = 'loop' AND groove IS NULL").fetchall()

    def samples_without_energy(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT id, rel_path FROM samples WHERE energy_db IS NULL OR tone IS NULL OR punch_db IS NULL").fetchall()

    def textures_unmeasured(self) -> list[sqlite3.Row]:
        """Ambience textures not yet told tonal or noise (v18)."""
        return self.conn.execute("SELECT * FROM hits WHERE kind = 'ambience' AND tonal IS NULL ORDER BY id").fetchall()

    def textures_untimed(self) -> list[sqlite3.Row]:
        """Ambience textures whose tempo hasn't been looked for (v19)."""
        return self.conn.execute("SELECT * FROM hits WHERE kind = 'ambience' AND bpm IS NULL ORDER BY id").fetchall()

    def hits_without_energy(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT id, rel_path FROM hits WHERE energy_db IS NULL OR tone IS NULL OR punch_db IS NULL OR voices IS NULL").fetchall()

    def set_energy(self, table: str, row_id: int, energy_db: float | None, tone: list[float] | None,
                   punch_db: float | None = None, voices: int | None = None) -> None:
        """A sample's or hit's loudness, tone and punch, and a hit's voices (a silent one: -240, []
        and 0, so it isn't measured again)."""
        assert table in ("samples", "hits"), table
        with self._lock:
            self.conn.execute(f"UPDATE {table} SET energy_db = ?, tone = ? WHERE id = ?",
                              (-240.0 if energy_db is None else energy_db, json.dumps(tone or []), row_id))
            self.conn.execute(f"UPDATE {table} SET punch_db = ? WHERE id = ?", (-240.0 if punch_db is None else punch_db, row_id))
            if table == "hits":
                self.conn.execute("UPDATE hits SET voices = ? WHERE id = ?", (voices or 0, row_id))

    def set_groove(self, sample_id: int, groove: dict | None) -> None:
        with self._lock:
            self.conn.execute("UPDATE samples SET groove = ? WHERE id = ?", (json.dumps(groove or {}), sample_id))

    def set_arrangement(self, zip_id: int, arrangement: dict | None) -> None:
        with self._lock:
            self.conn.execute("DELETE FROM arrangements WHERE zip_id = ?", (zip_id,))
            if arrangement:
                self.conn.execute(
                    "INSERT INTO arrangements(zip_id, bpm, bars, parts, detail, levels, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (zip_id, arrangement["bpm"], arrangement["bars"], json.dumps(arrangement["parts"]),
                     json.dumps(arrangement["detail"]) if arrangement.get("detail") is not None else None,
                     json.dumps(arrangement["levels"]) if arrangement.get("levels") is not None else None, now_iso()))

    def get_arrangement(self, zip_id: int) -> dict | None:
        r = self.conn.execute("SELECT bpm, bars, parts, detail, levels FROM arrangements WHERE zip_id = ?", (zip_id,)).fetchone()
        if not r:
            return None
        return {"bpm": r["bpm"], "bars": r["bars"], "parts": json.loads(r["parts"]),
                "detail": json.loads(r["detail"]) if r["detail"] else None,
                "levels": json.loads(r["levels"]) if r["levels"] else None}

    def events_without_shape(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT s.id, s.rel_path, s.bpm, s.bars, s.body_bars, s.shift_beats, s.source_offset_s, s.zip_id, z.kind AS zip_kind "
            "FROM samples s JOIN zips z ON z.id = s.zip_id WHERE s.kind = 'event' AND s.shape IS NULL").fetchall()

    def set_shape(self, sample_id: int, shape: dict) -> None:
        with self._lock:
            self.conn.execute("UPDATE samples SET shape = ? WHERE id = ?", (json.dumps(shape), sample_id))

    def zips_without_arrangement(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT * FROM zips WHERE status IN ('done', 'needs_review') AND kind = 'stems' "
            "AND id NOT IN (SELECT zip_id FROM arrangements WHERE detail IS NOT NULL AND levels IS NOT NULL "
            "AND json_extract(levels, '$.spectra') IS NOT NULL AND json_extract(levels, '$.vocals_measured') IS NOT NULL "
            "AND json_extract(levels, '$.hits') IS NOT NULL)").fetchall()

    def sample_by_path(self, rel_path: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM samples WHERE rel_path = ?", (rel_path,)).fetchone()

    def set_body_bars(self, sample_id: int, body_bars: int) -> None:
        with self._lock:
            self._update("samples", sample_id, {"body_bars": body_bars})

    def set_shift(self, sample_id: int, shift_beats: int) -> None:
        with self._lock:
            self._update("samples", sample_id, {"shift_beats": shift_beats})

    def delete_samples(self, zip_id: int, kind: Kinds = None) -> None:
        sql, args = _kind_filter(kind)
        self.conn.execute(f"DELETE FROM samples WHERE zip_id = ?{sql}", (zip_id, *args))

    def user_meta(self, zip_id: int, kind: Kinds = None) -> list[MatchEntry]:
        """favorite/rating/tags of a zip's samples, for matching after reprocessing."""
        where, args = _kind_filter(kind, "s.kind")
        sql = ("SELECT s.kind, s.bars, s.source_offset_s, s.favorite, s.rating, s.tags, s.shift_beats, st.file_name "
               f"FROM samples s JOIN stems st ON st.id = s.stem_id WHERE s.zip_id = ?{where}")
        return [(r["file_name"], r["kind"], r["bars"], r["source_offset_s"] or 0.0,
                 {"favorite": r["favorite"], "rating": r["rating"], "tags": r["tags"], "shift_beats": r["shift_beats"]})
                for r in self.conn.execute(sql, (zip_id, *args))
                if r["favorite"] or r["rating"] is not None or r["tags"] or r["shift_beats"]]

    def remove_samples(self, sample_ids: list[int]) -> list[tuple[sqlite3.Row, int]]:
        """Move samples from the index to `removed_samples`, so reprocessing doesn't bring them
        back. Returns (deleted row, removed id) pairs; moving the files is the caller's job."""
        if not sample_ids:
            return []
        qs = ", ".join("?" for _ in sample_ids)
        out = []
        with self.transaction():
            rows = self.conn.execute(
                "SELECT s.*, st.file_name AS stem_file FROM samples s LEFT JOIN stems st ON st.id = s.stem_id "
                f"WHERE s.id IN ({qs})", sample_ids).fetchall()
            for r in rows:
                rid = self._insert("removed_samples", dict(
                    zip_id=r["zip_id"], stem_file=r["stem_file"], kind=r["kind"], bars=r["bars"],
                    source_offset_s=r["source_offset_s"], sample=json.dumps(_restorable(r)),
                    fingerprint=r["fingerprint"], removed_at=now_iso()))
                out.append((r, rid))
            self.conn.execute(f"DELETE FROM samples WHERE id IN ({qs})", sample_ids)
        return out

    def removed_for_zip(self, zip_id: int, kind: Kinds = None) -> list[MatchEntry]:
        """Match entries whose value is the removed_samples id."""
        where, args = _kind_filter(kind)
        return [(r["stem_file"], r["kind"], r["bars"], r["source_offset_s"] or 0.0, r["id"])
                for r in self.conn.execute(f"SELECT * FROM removed_samples WHERE zip_id = ?{where}", (zip_id, *args))]

    def get_removed(self, removed_ids: list[int]) -> list[sqlite3.Row]:
        qs = ", ".join("?" for _ in removed_ids)
        return self.conn.execute(f"SELECT * FROM removed_samples WHERE id IN ({qs}) ORDER BY id", removed_ids).fetchall()

    def update_removed(self, removed_id: int, sample: dict[str, Any], fingerprint: bytes) -> None:
        """A reprocess re-cut a deleted sample (into the trash): keep what a restore puts back current."""
        self._update("removed_samples", removed_id, dict(sample=json.dumps(sample), fingerprint=fingerprint))

    def removed_ids_for_zip(self, zip_id: int) -> list[int]:
        return [r["id"] for r in self.conn.execute("SELECT id FROM removed_samples WHERE zip_id = ?", (zip_id,))]

    def delete_removed(self, removed_id: int) -> None:
        self.conn.execute("DELETE FROM removed_samples WHERE id = ?", (removed_id,))

    def rel_path_taken(self, rel_path: str) -> bool:
        return self.conn.execute("SELECT 1 FROM samples WHERE rel_path = ?", (rel_path,)).fetchone() is not None


def _kind_filter(kind: Kinds, column: str = "kind") -> tuple[str, tuple[str, ...]]:
    """SQL condition (with leading AND) for one kind, several kinds or none."""
    if not kind:
        return "", ()
    kinds = (kind,) if isinstance(kind, str) else tuple(kind)
    return f" AND {column} IN ({', '.join('?' for _ in kinds)})", kinds


# Sample columns kept for a restore (ids, the stem link and the fingerprint are handled apart).
RESTORE_COLUMNS = ("kind", "category", "rel_path", "bpm", "bars", "body_bars", "key_label", "key_camelot",
                   "duration_s", "sample_rate", "channels", "peak_db", "gain_applied_db", "source_offset_s", "energy_db", "tone", "punch_db",
                   "favorite", "rating", "tags", "shift_beats", "created_at")


def _restorable(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {k: row[k] for k in RESTORE_COLUMNS if k in keys}


# (stem file, kind, bars, source offset in seconds, value)
MatchEntry = tuple[str, str, "int | None", float, Any]


class SampleMatcher:
    """Finds "the same" sample after reprocessing: same stem, kind and length, and the nearest
    start within a tolerance (loops and events move when bar 1 changes; one-shots don't)."""

    def __init__(self, entries: list[MatchEntry], oneshot_tol_s: float, loop_tol_s: float):
        self._by: dict[tuple, list[tuple[float, Any]]] = {}
        for stem, kind, bars, offset, value in entries:
            self._by.setdefault((stem, kind, bars), []).append((float(offset), value))
        self._tol = {"oneshot": oneshot_tol_s}
        self._loop_tol = loop_tol_s

    def find(self, stem_file: str, kind: str, bars: int | None, offset_s: float) -> Any:
        tol = self._tol.get(kind, self._loop_tol)
        best = min(self._by.get((stem_file, kind, bars), []), key=lambda e: abs(e[0] - offset_s), default=None)
        return best[1] if best is not None and abs(best[0] - offset_s) <= tol + 1e-9 else None
