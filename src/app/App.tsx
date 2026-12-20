import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentProps, type ComponentType } from "react";
import {
  AudioCaptureError,
  MicrophoneCapture,
  type AudioCaptureLifecycleEvent,
  type AudioCaptureSession,
} from "../audio/microphone";
import { detectPitch } from "../audio/detectors/autocorrelation";
import { InputFilterChain, type InputFilterBand } from "../audio/inputFilterChain";
import { frequencyToNote, type DetectedNote } from "../pitch/note";
import { NoteStabilizer } from "../pitch/stabilizer";
import { GrandStaff } from "../components/GrandStaff";
import { ChunkLoadError } from "../components/ChunkLoadError";
import { toDisplayPitch } from "../instruments/displayPitch";
import { coachPitches } from "../instruments/coach";
import { instruments } from "../instruments/instruments";
import { getBrowserStorage, loadPreferences, savePreferences } from "../preferences/browserStorage";
import { instrumentOptions, maximumA4Hz, minimumA4Hz, targetInstrumentOptions, type Preferences } from "../preferences/preferences";
import { PitchHistory } from "../pitch/pitchHistory";
import type { SignalMonitorHandle } from "../components/SignalMonitor";
import { isLowPowerSignalMonitor } from "../audio/signalMonitor";
import { RoomNoiseGate } from "../audio/roomNoiseGate";
import { InputFilters } from "../components/InputFilters";
import { ListeningSessionClock } from "./listeningSessionClock";
import { saveLocalTextFile } from "./localDownload";
import {
  buildHistoryExport,
  formatHistoryExport,
  historyExportFileName,
  historyExportFormats,
  historyExportMediaType,
  type HistoryExportFormat,
} from "../pitch/historyExport";

type ListeningState = "idle" | "starting" | "listening" | "interrupted" | "error";

type SignalMonitorProps = ComponentProps<typeof import("../components/SignalMonitor").SignalMonitor>;

const SignalMonitor = lazy<ComponentType<SignalMonitorProps>>(() => import("../components/SignalMonitor").then(
  (module) => ({ default: module.SignalMonitor }),
  () => ({ default: () => <ChunkLoadError feature="Signal monitor" /> }),
));

export function App() {
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences(getBrowserStorage()));
  const capture = useRef<MicrophoneCapture | undefined>(undefined);
  const session = useRef<AudioCaptureSession | undefined>(undefined);
  const stabilizer = useRef(new NoteStabilizer());
  const inputFilterChain = useRef(new InputFilterChain());
  const roomNoiseGate = useRef(new RoomNoiseGate());
  const currentA4Hz = useRef(preferences.a4Hz);
  const inputFilters = useRef(preferences.inputFilters);
  const filtersBypassed = useRef(false);
  const lastDetection = useRef(0);
  const pitchHistory = useRef(new PitchHistory());
  const historyA4Hz = useRef(preferences.a4Hz);
  const listeningClock = useRef(new ListeningSessionClock());
  const attachSignalMonitor = useCallback((monitor: SignalMonitorHandle | null) => {
    session.current?.setSignalMonitor(
      monitor ? (frame) => monitor.draw(frame) : undefined,
      monitor ? isLowPowerSignalMonitor() : undefined,
    );
  }, []);
  const roomCalibrationStateRef = useRef<"idle" | "calibrating" | "active">("idle");
  const listeningStateRef = useRef<ListeningState>("idle");
  const operation = useRef(0);
  const [listeningState, setListeningState] = useState<ListeningState>("idle");
  const [message, setMessage] = useState("Ready to listen locally.");
  const [note, setNote] = useState<DetectedNote | undefined>(undefined);
  const [preferencesMessage, setPreferencesMessage] = useState("");
  const [historyEvents, setHistoryEvents] = useState<ReturnType<PitchHistory["snapshot"]>>([]);
  const [historyNowMs, setHistoryNowMs] = useState(0);
  const [signalMonitorEnabled, setSignalMonitorEnabled] = useState(false);
  const [roomCalibrationState, setRoomCalibrationState] = useState<"idle" | "calibrating" | "active">("idle");
  const [filterBypass, setFilterBypass] = useState(false);
  const [exportFormat, setExportFormat] = useState<HistoryExportFormat>("csv");
  const [exportMessage, setExportMessage] = useState("");

  function pauseIfHidden() {
    if (document.visibilityState === "hidden") session.current?.pause("background");
  }

  useEffect(() => {
    const handleVisibilityChange = () => {
      // Pause an interrupted session too, so a late running event cannot resume it unseen.
      pauseIfHidden();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      operation.current += 1;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      session.current?.setSignalMonitor(undefined);
      void capture.current?.stop();
    };
  }, []);

  const hasCompletedHistory = historyEvents[0]?.endMs !== undefined;
  useEffect(() => {
    if (listeningState !== "listening" || !hasCompletedHistory) return;

    // Age completed marks even when the detector keeps returning the same pitch.
    const timer = window.setInterval(() => {
      setHistoryNowMs(listeningClock.current.now(performance.now()));
    }, 250);
    return () => window.clearInterval(timer);
  }, [hasCompletedHistory, listeningState]);

  function listeningNow(timestamp = performance.now()) {
    return listeningClock.current.now(timestamp);
  }

  function pauseListeningClock(timestamp = performance.now()) {
    listeningClock.current.pause(timestamp);
  }

  function startListeningClock(timestamp = performance.now()) {
    listeningClock.current.start(timestamp);
  }

  function resetListeningHistory(timestamp = performance.now()) {
    listeningClock.current.reset(timestamp);
    historyA4Hz.current = currentA4Hz.current;
    setHistoryEvents(pitchHistory.current.reset());
    setHistoryNowMs(0);
    setNote(undefined);
  }

  function transition(state: ListeningState, nextMessage: string) {
    listeningStateRef.current = state;
    setListeningState(state);
    setMessage(nextMessage);
  }

  function resetSessionTransients() {
    session.current?.setSignalMonitor(undefined);
    stabilizer.current.reset();
    inputFilterChain.current.reset();
    roomNoiseGate.current.reset();
    roomCalibrationStateRef.current = "idle";
    setRoomCalibrationState("idle");
    lastDetection.current = 0;
    pauseListeningClock();
  }

  function endHistoryNote() {
    // An ended session has no sounding note to export. The displayed history stays frozen as it was.
    pitchHistory.current.update(undefined, listeningNow());
  }

  function handleLifecycle(event: AudioCaptureLifecycleEvent) {
    if (event.state === "running") {
      if (listeningStateRef.current === "interrupted" && session.current) {
        startListeningClock();
        transition("listening", `Listening locally at ${session.current.sampleRate} Hz.`);
        // The page may have been hidden while Resume was still pending.
        pauseIfHidden();
      }
      return;
    }
    resetSessionTransients();
    if (event.state === "suspended") {
      const reason = event.reason === "route-change"
        ? "The microphone route changed. Resume listening to continue."
        : event.reason === "background"
          ? "Listening paused while the page was in the background. Resume listening to continue."
          : "Microphone audio was suspended. Resume listening to continue.";
      transition("interrupted", reason);
      return;
    }

    session.current = undefined;
    endHistoryNote();
    transition(
      "error",
      event.state === "failed"
        ? event.error.message
        : event.reason === "device-lost"
          ? "The microphone disconnected. Connect it and try again."
          : "The microphone audio session ended. Try again.",
    );
  }

  async function stopListening() {
    const activeSession = session.current;
    if (!activeSession) return;
    operation.current += 1;
    session.current = undefined;
    resetSessionTransients();
    endHistoryNote();
    await activeSession.stop();
    transition("idle", "Listening stopped. Microphone resources were released.");
  }

  async function toggleListening() {
    if (listeningStateRef.current === "starting") {
      operation.current += 1;
      await capture.current?.stop();
      resetSessionTransients();
      transition("idle", "Microphone startup canceled. No audio session is active.");
      return;
    }

    if (listeningStateRef.current === "interrupted" && session.current) {
      const interruptedSession = session.current;
      try {
        await interruptedSession.resume();
      } catch (error) {
        if (session.current !== interruptedSession) return;
        await capture.current?.stop();
        if (session.current !== interruptedSession) return;
        session.current = undefined;
        endHistoryNote();
        transition("error", error instanceof AudioCaptureError ? error.message : "Microphone audio could not resume. Try again.");
      }
      return;
    }

    if (session.current) {
      await stopListening();
      return;
    }

    if (listeningStateRef.current === "interrupted" || listeningStateRef.current === "listening") return;

    const currentOperation = ++operation.current;
    transition("starting", "Requesting microphone access...");
    inputFilterChain.current.reset();
    inputFilterChain.current.configure(inputFilters.current, filtersBypassed.current);

    try {
      let startupLifecycleEvent: AudioCaptureLifecycleEvent | undefined;
      capture.current ??= new MicrophoneCapture();
      const startedSession = await capture.current.start((frame) => {
        if (currentOperation !== operation.current || listeningStateRef.current !== "listening") return;
        const frameTimestamp = performance.now();
        if (frameTimestamp - lastDetection.current < 80) {
          return;
        }
        lastDetection.current = frameTimestamp;
        const timestamp = listeningNow(frameTimestamp);

        const sampleRate = session.current?.sampleRate ?? 44_100;
        const filteredFrame = inputFilterChain.current.process(frame, sampleRate);
        const estimate = roomNoiseGate.current.process(
          filteredFrame,
          roomNoiseGate.current.state === "calibrating" ? null : detectPitch(filteredFrame, sampleRate),
        );
        if (roomCalibrationStateRef.current === "calibrating" && roomNoiseGate.current.state !== "calibrating") {
          const calibrationState = roomNoiseGate.current.state === "active" ? "active" : "idle";
          roomCalibrationStateRef.current = calibrationState;
          setRoomCalibrationState(calibrationState);
          setMessage(calibrationState === "active"
            ? "Room noise calibrated locally for this listening session."
            : "The room is already below the detector noise threshold. Calibration is not needed.");
        }
        const a4Hz = currentA4Hz.current;
        if (a4Hz !== historyA4Hz.current) {
          // Keep all notes in the export on the same tuning reference.
          historyA4Hz.current = a4Hz;
          stabilizer.current.reset();
          setHistoryEvents(pitchHistory.current.reset());
        }
        const stableNote = stabilizer.current.update(
          estimate ? frequencyToNote(estimate.frequencyHz, a4Hz) : null,
        );
        const nextHistory = pitchHistory.current.update(stableNote?.midi, timestamp);
        if (nextHistory) {
          setHistoryEvents(nextHistory);
          setHistoryNowMs(timestamp);
        }
        setNote(stableNote ?? undefined);
      }, (event) => {
        if (currentOperation !== operation.current) return;
        if (listeningStateRef.current === "starting") {
          startupLifecycleEvent = event;
        } else {
          handleLifecycle(event);
        }
      });
      if (currentOperation !== operation.current) {
        await startedSession.stop();
        return;
      }
      session.current = startedSession;
      resetListeningHistory();
      if (startupLifecycleEvent && startupLifecycleEvent.state !== "running") {
        handleLifecycle(startupLifecycleEvent);
      } else {
        transition("listening", `Listening locally at ${session.current.sampleRate} Hz.`);
      }
      // The visibility change may have arrived while there was no session to pause.
      pauseIfHidden();
    } catch (error) {
      if (currentOperation !== operation.current || (error instanceof AudioCaptureError && error.code === "start-canceled")) return;
      resetSessionTransients();
      transition(
        "error",
        error instanceof AudioCaptureError
          ? error.message
          : "Live Staff could not start listening.",
      );
    }
  }

  function updatePreferences(update: Partial<Preferences>) {
    const nextPreferences = { ...preferences, ...update };
    setPreferences(nextPreferences);
    currentA4Hz.current = nextPreferences.a4Hz;
    inputFilters.current = nextPreferences.inputFilters;
    inputFilterChain.current.configure(nextPreferences.inputFilters, filtersBypassed.current);
    setPreferencesMessage(
      savePreferences(getBrowserStorage(), nextPreferences)
        ? "Preference saved on this device."
        : "This browser cannot save preferences. Your choice will apply until you reload.",
    );
  }

  function clearRoomCalibration() {
    // A finished or running calibration no longer applies, so the status must not keep claiming it.
    if (roomCalibrationStateRef.current !== "idle" && listeningStateRef.current === "listening") {
      setMessage("The filter change cleared room noise calibration. Calibrate again if needed.");
    }
    roomNoiseGate.current.reset();
    roomCalibrationStateRef.current = "idle";
    setRoomCalibrationState("idle");
  }

  const selectedInstrumentOption = instrumentOptions.find(
    (instrument) => instrument.id === preferences.instrumentId,
  )!;
  const selectedInstrument = instruments.find(
    (instrument) => instrument.id === selectedInstrumentOption.definitionId,
  )!;
  const targetOption = targetInstrumentOptions.find((instrument) => instrument.id === preferences.targetInstrumentId);
  const targetInstrument = targetOption && instruments.find((instrument) => instrument.id === targetOption.definitionId)!;
  const primaryPitchDisplay = selectedInstrument.writtenToConcertSemitones === 0 ? "concert" : "written";
  const comparedPitches = note && targetInstrument && coachPitches(note.midi, selectedInstrument, targetInstrument);
  const displayPitch = comparedPitches?.player ?? (note && toDisplayPitch(note.midi, primaryPitchDisplay, selectedInstrument));
  const targetPitch = comparedPitches?.target;
  const concertPitch = note && toDisplayPitch(note.midi, "concert", selectedInstrument);
  const pitchLabel = primaryPitchDisplay === "concert"
    ? "Concert pitch"
    : `Written pitch for ${selectedInstrument.name}`;

  async function exportHistory() {
    const events = pitchHistory.current.snapshot();
    if (events.length === 0) {
      setExportMessage("No stable notes to export yet.");
      return;
    }

    const historyDocument = buildHistoryExport({
      events,
      nowMs: listeningNow(),
      instrumentId: preferences.instrumentId,
      instrument: selectedInstrument,
      pitchDisplay: primaryPitchDisplay,
      roomCalibrationState,
      filtersBypassed: filterBypass,
      inputFilters: preferences.inputFilters,
      a4Hz: historyA4Hz.current,
    });

    try {
      const result = await saveLocalTextFile({
        name: historyExportFileName(exportFormat),
        type: historyExportMediaType(exportFormat),
        contents: formatHistoryExport(historyDocument, exportFormat),
      });
      setExportMessage(
        result === "shared"
          ? "Shared from this device. Nothing was uploaded."
          : "Downloaded to this device. Nothing was uploaded.",
      );
    } catch (error) {
      setExportMessage(
        error instanceof DOMException && error.name === "AbortError"
          ? "Export canceled."
          : "The history file could not be saved on this device.",
      );
    }
  }

  return (
    <main className="app-shell">
      <section className="hero" aria-labelledby="app-title">
        <header className="app-header">
          <div>
            <p className="eyebrow">Live notation, not another tuner</p>
            <h1 id="app-title">Live Staff</h1>
          </div>
          <p className="lede">Play a note. See it appear on the staff.</p>
        </header>
        <section className="listening-control" aria-label="Listening control">
          <p className="signal-label">Input</p>
          <div className="listening-actions">
            <button
              type="button"
              onClick={() => void toggleListening()}
              aria-describedby="listening-status"
            >
              <span className="listen-indicator" aria-hidden="true" />
              {listeningState === "starting"
                ? "Cancel starting"
                : listeningState === "listening"
                  ? "Stop listening"
                  : listeningState === "interrupted"
                    ? "Resume listening"
                    : "Start listening"}
            </button>
            {listeningState === "interrupted" && (
              <button type="button" onClick={() => void stopListening()} aria-describedby="listening-status">
                Stop listening
              </button>
            )}
          </div>
          <p
            id="listening-status"
            className="status"
            role="status"
            aria-live="polite"
            data-state={listeningState}
          >
            {message}
          </p>
        </section>
        <div className="live-workspace">
          <GrandStaff
            midi={displayPitch?.midi}
            noteName={displayPitch?.name}
            accidentalPreference={primaryPitchDisplay === "written" ? selectedInstrument.accidentalPreference ?? "sharp" : "sharp"}
            pitchLabel={pitchLabel}
            loadRenderer
            historyEvents={historyEvents}
            historyNowMs={historyNowMs}
            instrument={selectedInstrument}
            pitchDisplay={primaryPitchDisplay}
            targetComparison={targetInstrument ? {
              label: targetInstrument.writtenToConcertSemitones === 0
                ? "Target concert pitch"
                : `Target written pitch for ${targetInstrument.name}`,
              noteName: targetPitch?.name ?? "--",
            } : undefined}
          />
          <section className="note-display" aria-label="Detected pitch">
            <p className="note-name">{displayPitch?.name ?? "--"}</p>
            <p className="note-kind">
              {pitchLabel}
            </p>
            <dl className="note-details">
              <div>
                <dt>Frequency</dt>
                <dd>{note ? `${note.frequencyHz.toFixed(1)} Hz` : "Waiting"}</dd>
              </div>
              <div>
                <dt>Pitch center</dt>
                <dd>{note ? `${note.cents >= 0 ? "+" : ""}${note.cents} cents` : "--"}</dd>
              </div>
            </dl>
            {primaryPitchDisplay === "written" && concertPitch && (
              <details className="pitch-reference">
                <summary>Pitch reference</summary>
                <p>Sounding concert pitch: {concertPitch.name}</p>
              </details>
            )}
          </section>
        </div>
        <section className="history-export" aria-label="Export pitch history">
          <label>
            Format
            <select
              value={exportFormat}
              aria-describedby="history-export-guidance"
              onChange={(event) => setExportFormat(event.target.value as HistoryExportFormat)}
            >
              {historyExportFormats.map((format) => (
                <option key={format} value={format}>
                  {format === "csv" ? "CSV" : format === "json" ? "JSON" : "Plain text"}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={historyEvents.length === 0}
            aria-describedby="history-export-guidance"
            onClick={() => void exportHistory()}
          >
            Export history
          </button>
          <p id="history-export-guidance" className="visually-hidden">
            Downloads the current bounded stable-note history onto this device.
            Timing is observed elapsed time, not beats or meter.
            Nothing is uploaded.
          </p>
          <p className="history-export-status" role="status" aria-live="polite">
            {exportMessage}
          </p>
        </section>
        <details className="preferences">
          <summary>
            <span>
              <span className="signal-label">Setup</span>
              <span className="settings-title">Instrument and input settings</span>
            </span>
            <span className="settings-summary">{selectedInstrumentOption.label}</span>
          </summary>
          <div className="preferences-panel">
            <label>
              Instrument
              <select
                id="instrument"
                value={preferences.instrumentId}
                aria-describedby="instrument-guidance"
                onChange={(event) => updatePreferences({ instrumentId: event.target.value as Preferences["instrumentId"] })}
              >
                {instrumentOptions.map((instrument) => (
                  <option key={instrument.id} value={instrument.id}>
                    {instrument.label}
                  </option>
                ))}
              </select>
            </label>
            <p id="instrument-guidance" className="preferences-help" role="status" aria-live="polite">
              Concert instruments show concert notation. Transposing instruments show their written notation. Changes apply immediately.
            </p>
            <label>
              Compare with target instrument
              <select
                id="target-instrument"
                value={preferences.targetInstrumentId}
                aria-describedby="target-instrument-guidance"
                onChange={(event) => updatePreferences({ targetInstrumentId: event.target.value as Preferences["targetInstrumentId"] })}
              >
                <option value="off">No target</option>
                {targetInstrumentOptions.map((instrument) => (
                  <option key={instrument.id} value={instrument.id}>
                    {instrument.label}
                  </option>
                ))}
              </select>
            </label>
            <p id="target-instrument-guidance" className="preferences-help">
              Shows the target pitch as text beside your staff. No target staff is rendered. Target choice is saved on this device.
            </p>
            <label>
              A4 reference pitch: {preferences.a4Hz} Hz
              <input
                type="range"
                min={minimumA4Hz}
                max={maximumA4Hz}
                step={1}
                value={preferences.a4Hz}
                aria-label="A4 reference pitch"
                aria-describedby="a4-reference-guidance"
                aria-valuetext={`${preferences.a4Hz} hertz`}
                onChange={(event) => updatePreferences({ a4Hz: Number(event.target.value) })}
              />
            </label>
            <p id="a4-reference-guidance" className="preferences-help">
              Retuning while listening clears recent notes.
            </p>
            <InputFilters bands={preferences.inputFilters} bypassed={filterBypass} onBypass={(bypassed) => {
              filtersBypassed.current = bypassed;
              setFilterBypass(bypassed);
              inputFilterChain.current.configure(inputFilters.current, bypassed);
              stabilizer.current.reset();
              clearRoomCalibration();
            }} onChange={(bands: readonly InputFilterBand[]) => {
              inputFilterChain.current.reset();
              stabilizer.current.reset();
              clearRoomCalibration();
              updatePreferences({ inputFilters: bands });
            }} />
            <button
              type="button"
              disabled={listeningState !== "listening"}
              // Stays focusable while calibrating so keyboard focus is not lost.
              aria-disabled={roomCalibrationState === "calibrating"}
              onClick={() => {
                if (roomCalibrationState === "calibrating") return;
                roomNoiseGate.current.startCalibration();
                stabilizer.current.reset();
                setNote(undefined);
                roomCalibrationStateRef.current = "calibrating";
                setRoomCalibrationState("calibrating");
                setMessage("Calibrating room noise. Stay quiet for about one second.");
              }}
            >
              {roomCalibrationState === "calibrating" ? "Calibrating room noise..." : "Calibrate room noise"}
            </button>
            <p className="preferences-help">
              Optional and session-only. Stay quiet briefly; louder voice and instrument notes remain detectable.
              {roomCalibrationState === "active" ? " Calibration is active." : ""}
            </p>
            <details className="advanced-settings">
              <summary>Advanced diagnostics</summary>
              <div className="advanced-settings-panel">
                <label className="signal-monitor-toggle">
                  <input
                    type="checkbox"
                    checked={signalMonitorEnabled}
                    aria-describedby="signal-monitor-guidance"
                    onChange={(event) => setSignalMonitorEnabled(event.target.checked)}
                  />
                  Show waveform and spectrum
                </label>
                <p id="signal-monitor-guidance" className="preferences-help">
                  Runs locally only while enabled and listening. Turn it off to stop diagnostic analysis immediately.
                </p>
                {signalMonitorEnabled && (
                  listeningState === "listening"
                    ? (
                        <Suspense fallback={<p className="signal-monitor-empty">Preparing local diagnostics...</p>}>
                          <SignalMonitor ref={attachSignalMonitor} bands={preferences.inputFilters} bypassed={filterBypass} />
                        </Suspense>
                      )
                    : <p className="signal-monitor-empty" role="status">Start listening to inspect the microphone signal.</p>
                )}
              </div>
            </details>
            <p className="preferences-status" role="status" aria-live="polite">
              {preferencesMessage}
            </p>
          </div>
        </details>
      </section>
      <aside className="privacy-note">
        <h2>Private by design</h2>
        <p>
          Microphone audio is analyzed in your browser. It is not uploaded,
          recorded, or sent to a server.
        </p>
      </aside>
    </main>
  );
}
