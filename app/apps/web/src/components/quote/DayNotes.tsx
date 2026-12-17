/* 0246 (Elise, 2026-12-17) · one optional text box per day of a multi-day
   option, to say why the day is needed. Drawn under the lines while the Day
   column is shown. Each note prints beside "Day N" in the client text and on
   the printed quote. A read-only option draws only the days that have one. */

import { QUOTE_DAY_NOTE_MAX } from '@theone/shared';
import { lastDay, type DraftSection } from '../../lib/quoteDraft';
import { ClientTag, GrowBox } from './SectionNotes';

interface DayNotesProps {
  section: DraftSection;
  editable: boolean;
  onChange: (next: DraftSection) => void;
}

export function DayNotes({ section, editable, onChange }: DayNotesProps) {
  const days = Array.from({ length: lastDay(section.lines) }, (_v, i) => i + 1).filter(
    (day) => editable || (section.day_notes[day - 1] ?? '').trim() !== '',
  );
  if (days.length === 0) return null;
  const set = (day: number, note: string) => {
    const day_notes = Array.from({ length: Math.max(section.day_notes.length, day) }, (_v, i) => section.day_notes[i] ?? '');
    day_notes[day - 1] = note;
    onChange({ ...section, day_notes });
  };
  return (
    <div className="day-notes" role="group" aria-label="Day notes">
      <div className="sec-note-lbl">
        Day notes
        <span className="hint">optional — why the day is needed</span>
        <ClientTag title="Printed for the client beside the day" />
      </div>
      {days.map((day) => {
        const id = `sec-${section.key}-day-${day}`;
        return (
          <div className="day-note" key={day}>
            <label htmlFor={id}>Day {day}</label>
            <GrowBox id={id} value={section.day_notes[day - 1] ?? ''} disabled={!editable} maxLength={QUOTE_DAY_NOTE_MAX} onChange={(v) => set(day, v)} />
          </div>
        );
      })}
    </div>
  );
}
