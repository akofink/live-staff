import { useEffect, useRef, useState } from "react";
import { ChunkLoadError } from "./ChunkLoadError";
import type { AccidentalPreference } from "../instruments/instruments";
import type { InstrumentDefinition } from "../instruments/instruments";
import { toDisplayPitch, type PitchRepresentation } from "../instruments/displayPitch";
import type { PitchHistoryEvent } from "../pitch/pitchHistory";
import { selectActiveStaff, type ActiveStaff } from "../notation/staffRouter";
import { staffHistorySpacings, type StaffHistorySpacing } from "../notation/staffHistoryLayout";

type GrandStaffRenderer = typeof import("../notation/vexflowGrandStaffRenderer");

let rendererModule: Promise<GrandStaffRenderer> | undefined;

function loadVexflowRenderer(): Promise<GrandStaffRenderer> {
  // Draw only once the music font can be measured. A font that fails to load shows the staff error.
  rendererModule ??= import("../notation/vexflowGrandStaffRenderer").then(async (renderer) => {
    await renderer.musicFontReady;
    return renderer;
  });
  return rendererModule;
}

interface GrandStaffProps {
  readonly midi: number | undefined;
  readonly noteName: string | undefined;
  readonly accidentalPreference: AccidentalPreference;
  readonly pitchLabel: string;
  readonly loadRenderer: boolean;
  readonly historyEvents: readonly PitchHistoryEvent[];
  readonly historyNowMs: number;
  readonly instrument: InstrumentDefinition;
  readonly pitchDisplay: PitchRepresentation;
  readonly targetComparison?: { readonly label: string; readonly noteName: string };
}

export function GrandStaff({ midi, noteName, accidentalPreference, pitchLabel, loadRenderer, historyEvents, historyNowMs, instrument, pitchDisplay, targetComparison }: GrandStaffProps) {
  const container = useRef<HTMLDivElement>(null);
  const [activeStaff, setActiveStaff] = useState<ActiveStaff | undefined>(undefined);
  const [rendererState, setRendererState] = useState<"loading" | "ready" | "failed">("loading");
  const [historySpacing, setHistorySpacing] = useState<StaffHistorySpacing>("event");

  useEffect(() => {
    const element = container.current;
    if (!element) {
      return;
    }

    if (!loadRenderer) {
      element.replaceChildren();
      return;
    }

    let cancelled = false;
    let observer: ResizeObserver | undefined;

    void loadVexflowRenderer().then(({ renderGrandStaff }) => {
      if (cancelled) {
        return;
      }

      const nextActiveStaff = midi === undefined
        ? undefined
        : selectActiveStaff(activeStaff, midi);
      if (nextActiveStaff && nextActiveStaff !== activeStaff) {
        setActiveStaff(nextActiveStaff);
      }
      const displayHistory = historyEvents.map((event) => ({
        ...event,
        concertMidi: toDisplayPitch(event.concertMidi, pitchDisplay, instrument).midi,
      }));
      const render = () => renderGrandStaff(element, midi, nextActiveStaff, accidentalPreference, element.clientWidth, displayHistory, historyNowMs, historySpacing);
      observer = new ResizeObserver(render);
      observer.observe(element);
      render();
      setRendererState("ready");
    }, () => {
      if (!cancelled) {
        setRendererState("failed");
      }
    });

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [accidentalPreference, activeStaff, historyEvents, historyNowMs, historySpacing, instrument, loadRenderer, midi, pitchDisplay]);

  const activeStaffName = midi === undefined
    ? undefined
    : selectActiveStaff(activeStaff, midi);
  const historyDescription = historyEvents.reduce<{ staff: ActiveStaff | undefined; descriptions: string[] }>((summary, event) => {
    const pitch = toDisplayPitch(event.concertMidi, pitchDisplay, instrument);
    const staff = event.endMs === undefined && activeStaffName
      ? activeStaffName
      : selectActiveStaff(summary.staff, pitch.midi);
    const ageSeconds = Math.max(0, Math.round((historyNowMs - event.onsetMs) / 1_000));
    const description = event.endMs === undefined
      ? `${pitch.name}, current, ${staff} staff`
      : `${pitch.name}, ${staff} staff, about ${ageSeconds} seconds old`;
    return { staff, descriptions: [...summary.descriptions, description] };
  }, { staff: undefined, descriptions: [] }).descriptions.join("; ");
  const description = noteName && activeStaffName
    ? `Grand staff with a 10-second pitch history showing current ${pitchLabel.toLowerCase()} ${noteName} on the ${activeStaffName} staff`
    : historyEvents.length > 0
      ? `Grand staff with ${historyEvents.length} recent ${pitchDisplay} pitch ${historyEvents.length === 1 ? "event" : "events"}`
      : "Grand staff with an empty 10-second pitch history";

  const spacingCaption = historySpacing === "proportional" ? "proportional time" : "event history";

  return (
    <figure className="staff-display" aria-label={description}>
      <div ref={container} className="staff-graphic" hidden={rendererState === "failed"} aria-busy={loadRenderer && rendererState === "loading"} aria-hidden="true" />
      {rendererState === "failed" && <ChunkLoadError feature="Staff notation" />}
      <figcaption>
        <span>{noteName && activeStaffName ? `${pitchLabel}: ${noteName}. ${activeStaffName === "bass" ? "Bass" : "Treble"} staff.` : historyEvents.length > 0 ? "Recent pitch memory." : "Waiting for a stable pitch."}</span>
        <span aria-hidden="true">Past 10s · {spacingCaption} · current</span>
        <span className="visually-hidden">{historyDescription ? `Pitch history, oldest to newest: ${historyDescription}.` : "No recent stable notes."}</span>
      </figcaption>
      {targetComparison && (
        <p className="staff-target-pitch">
          {targetComparison.label}: <strong>{targetComparison.noteName}</strong>
        </p>
      )}
      <fieldset className="history-spacing">
        <legend>History spacing</legend>
        {staffHistorySpacings.map((spacing) => (
          <label key={spacing}>
            <input
              type="radio"
              name="history-spacing"
              value={spacing}
              checked={historySpacing === spacing}
              aria-describedby="history-spacing-guidance"
              onChange={() => setHistorySpacing(spacing)}
            />
            {spacing === "proportional" ? "Proportional time" : "Event spacing"}
          </label>
        ))}
        <p id="history-spacing-guidance">
          Event spacing places completed notes equally.
          Proportional time places them by observed onset in the past 10 seconds.
          Empty space is not a rest, beat, or note value.
        </p>
      </fieldset>
    </figure>
  );
}
