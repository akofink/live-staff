# Live Staff

Try the production site at [live-staff.akofink.com](https://live-staff.akofink.com/).

Live Staff is a free, client-side web app that listens to one dominant sustained instrument or voice and displays stable, instrument-aware notation live.
The published app includes local microphone capture, written-pitch transposition, a persistent grand staff, a bounded 10-second pitch history, room calibration, optional signal diagnostics, and bounded input filters.

## Status

The monophonic microphone-to-staff experience is shipped through the interactive filter chain in PR #65.
The in-repository autocorrelation detector is a proof of concept over a 55 to 1,000 Hz range.
It can show the wrong octave, especially on piano, and that limitation is accepted until a specific fix is requested.
The site is an unversioned personal preview, not a 1.0 release program.
Polyphony and source association remain out of scope.

## Privacy

Microphone audio is analyzed locally in the browser.
It is not uploaded, recorded, or sent to a server.
No account or backend is planned for the core product.

After the application loads online, it continues working if the connection is lost.
A new visit or reload requires a connection.
The app does not install a service worker or persist an offline application cache.

## Requirements

- Node.js 22 or later
- A modern browser with Web Audio and `getUserMedia` support for listening

## Local Development

```sh
npm ci
npm run dev
```

## Commands

```sh
npm run build
npm run lint
npm test
npm run test:privacy
npm run verify:privacy
npm run evaluate:fixtures
npm run evaluate:performance
```

`npm run build` includes the production entry-JavaScript budget check.
Run `npm run verify:privacy` after building `dist`.
`npm run evaluate:fixtures` writes the headless browser report to `test-results/fixture-evaluation.json` but does not yet enforce detector accuracy thresholds.

The production build serves assets from the custom-domain root.
Set `VITE_BASE_PATH` only when building for a non-root deployment path.

## Documentation

- [Product vision](docs/product-vision.md)
- [Product specification](docs/product-spec.md)
- [UX](docs/ux.md)
- [Architecture](docs/architecture.md)
- [Audio and pitch detection](docs/audio-and-pitch-detection.md)
- [Room-noise calibration](docs/room-noise-calibration.md)
- [Input filter chain](docs/input-filter-chain-design.md)
- [Browser-only multi-pitch feasibility](docs/multi-pitch-feasibility.md)
- [Browser-only melody transcription feasibility](docs/melody-transcription-feasibility.md)
- [Music theory and transposition](docs/music-theory-and-transposition.md)
- [Testing strategy](docs/testing-strategy.md)
- [Browser fixture evaluation](docs/browser-fixture-evaluation.md)
- [Fixture capture protocol](docs/fixture-capture-protocol.md)
- [Fixture capture kit](docs/fixture-capture-kit.md)
- [Release policy](docs/release-policy.md)
- [Historical support notes](docs/release-evidence/1.0-candidate.md)
- [Personal preview decision](docs/adr/0005-personal-preview-not-release-program.md)
- [Roadmap](docs/roadmap.md)
- [Working flow](docs/working-flow.md)

## License

Live Staff is available under the [MIT License](LICENSE).
The staff music font is a subset of Bravura, renamed Live Staff Music and distributed under the [SIL Open Font License](public/licenses/live-staff-music-OFL.txt).
To draw a new glyph, add it to `src/notation/musicFont/glyphs.json` and run `uv run scripts/subset-music-font.py`.

## Contributing and Support

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.
See [SUPPORT.md](SUPPORT.md) for questions and general help.
Read [SECURITY.md](SECURITY.md) before reporting a security vulnerability.
