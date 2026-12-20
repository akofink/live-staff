# User Experience

## First Run

The first screen explains the value in one sentence and provides a prominent Start listening action beside the listening state.
Instrument, target-instrument comparison, A4 reference pitch, room calibration, and bounded input-filter controls are available in a collapsed Setup disclosure.
The A4 reference defaults to 440 Hz and can be adjusted from 415 to 466 Hz.
Retuning while listening updates detection without restarting the microphone and clears recent notes so the history uses one reference.
Changing the reference after stopping does not alter the frozen history or its export.
Instrument selection determines the primary notation: concert instruments use concert notation and transposing instruments use their written notation.
It remains available while listening so the current text and staff update immediately without restarting capture.
It states clearly that audio remains on the device.

## Listening States

- Before permission: instrument selection and an explicit Start listening action.
- Active without a stable note: a calm waiting state that does not flicker through guesses.
- Active with a stable note: a persistent grand staff with the current note held in a stable current position, recent committed notes advancing independently in the bounded 10-second history, a session-only choice between equal event spacing and proportional onset time, an optional compact concert-pitch reference for transposing instruments, and an optional session-only target-instrument pitch readout.
- Failure: a concise explanation with a recovery action for denied permission, unavailable input, or unsupported browser behavior.

## Main Screen

The primary visual hierarchy is compact header, listening control, persistent grand staff with integrated 10-second history, current-note details, local history export, and compact setup.
Frequency, cents, and confidence are secondary to notation.
When a target instrument is chosen, a compact text line immediately below the player's staff caption shows its written pitch, or its concert pitch for a concert target. This is a text comparison only: the player staff remains primary and no target staff is rendered. Target choices are saved on this device and include only existing treble- or bass-clef definitions.
This keeps the comparison visible on a 320 px phone without a second staff or a separate history lane; the player's notation remains primary.
The target choice adds nothing to the main screen until it is set and remains selected on later visits.
Recent notes represent committed stable-note events rather than raw detector updates, and the active note stays fixed at the current position while completed events advance through the compact history lane.
Event spacing remains the default a-rhythmic layout.
Proportional time places completed notes by observed onset so chronology is visible as horizontal space.
That space is not a rest, beat, note value, or classified silence.
Export is an explicit user action that downloads or shares the current bounded history on the device.
It stays disabled until at least one committed event exists.
The control names CSV, JSON, and plain-text formats, states that timing is observed elapsed time, and confirms that nothing is uploaded.

## Responsive Behavior

The persistent grand staff and primary control must remain prominent on a 320 px wide phone.
At 390 by 844 CSS pixels, the idle screen shows the title, Start listening, grand staff, detected pitch, and collapsed Setup summary in full without scrolling.
Secondary detail may stack beneath the staff rather than compete with it.
The staff history fits the available width without horizontal page scrolling.
Desktop and tablet layouts may place settings or privacy details beside the main notation.

## Accessibility

All controls must be keyboard operable and have accessible names.
The detected note, pitch display, and active treble or bass staff must be represented in text as well as graphics.
Listening and error state should be announced appropriately without overwhelming screen-reader users.
Respect reduced-motion preferences and do not communicate state by color alone.

## Conceptual Wireframe

```text
Live Staff

[ Start listening ]

       [ persistent grand staff ]
       [ optional target pitch beneath player caption ]
       [ Event spacing | Proportional time ]

Written: C5
[ Pitch reference: Concert B-flat4 ]
Listening: Stable

[ Export history: CSV JSON TXT ]
[ Setup: B-flat trumpet ]
[ Advanced diagnostics ]
```

The advanced disclosure can opt into a raw waveform and spectrum with the composed detector-filter response.
Native controls are the accessibility baseline.
A formal screen-reader or device-certification pass is not a current requirement.
