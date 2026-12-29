import { build } from "vite";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function openWithSyntheticTone(page: Page, initialHz: number) {
  await page.addInitScript((hz) => {
    const input = { hz };
    class TestAudioContext {
      readonly sampleRate = 48_000;
      readonly state = "running";
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createAnalyser() {
        let sample = 0;
        return {
          fftSize: 0,
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let i = 0; i < frame.length; i += 1) {
              frame[i] = 0.5 * Math.sin((2 * Math.PI * input.hz * (sample + i)) / 48_000);
            }
            sample += frame.length;
          },
        };
      }
      close() { return Promise.resolve(); }
    }
    Object.defineProperty(window, "syntheticTone", { value: input });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [] }),
    });
  }, initialHz);
  await page.goto("/");
}

async function openWithSilentStream(page: Page) {
  await page.addInitScript(() => {
    const sourceContext = new AudioContext();
    const destination = sourceContext.createMediaStreamDestination();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve(destination.stream),
    });
  });
  await page.goto("/");
}

/** Measures the painted extent of note heads and accidentals; SVG boxes report the whole font line. */
async function expectNoteInkInside(page: Page, group: string) {
  await expect(page.locator(`.staff-graphic ${group} text`).first()).toBeAttached();
  const { top, bottom, height } = await page.locator(".staff-graphic svg").evaluate((element: SVGSVGElement, selector) => {
    const context = document.createElement("canvas").getContext("2d")!;
    const extents = Array.from(element.querySelectorAll<SVGTextElement>(`${selector} text`), (glyph) => {
      const style = getComputedStyle(glyph);
      context.font = `${style.fontSize} ${style.fontFamily}`;
      const ink = context.measureText(glyph.textContent!);
      const y = glyph.y.baseVal.getItem(0).value - element.viewBox.baseVal.y;
      return [y - ink.actualBoundingBoxAscent, y + ink.actualBoundingBoxDescent];
    });
    return {
      top: Math.min(...extents.map(([edge]) => edge)),
      bottom: Math.max(...extents.map(([, edge]) => edge)),
      height: element.viewBox.baseVal.height,
    };
  }, group);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThanOrEqual(height);
}

// Both ends of what can be drawn: the detector limits, moved by A4 and by written transposition.
for (const { label, hz, a4Hz, instrument, note } of [
  { label: "high written note", hz: 987.77, a4Hz: 440, instrument: "e-flat-alto-saxophone", note: "A-flat6" },
  { label: "lowest note", hz: 55, a4Hz: 466, instrument: "concert", note: "G#1" },
]) {
  test(`keeps the ${label} (${note}) inside the staff, now and in history`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await openWithSyntheticTone(page, hz);
    await page.locator(".preferences > summary").press("Enter");
    await page.getByLabel(/^Instrument/).selectOption(instrument);
    await page.getByLabel("A4 reference pitch").fill(`${a4Hz}`);
    await page.getByRole("button", { name: "Start listening" }).click();
    await expect(page.locator(".note-name")).toHaveText(note);
    await expectNoteInkInside(page, ".vf-staff-note-current");

    await page.evaluate(() => { (window as unknown as { syntheticTone: { hz: number } }).syntheticTone.hz = 440; });
    await expect(page.locator(".vf-staff-note-history")).not.toHaveCount(0);
    await expectNoteInkInside(page, ".vf-staff-note-history");
  });
}

for (const { hz, note } of [{ hz: 73.42, note: "D2" }, { hz: 65.41, note: "C2" }, { hz: 58.27, note: "A#1" }]) {
  test(`keeps ${note} inside the grand staff viewport`, async ({ page }) => {
    await openWithSyntheticTone(page, hz);
    await page.getByRole("button", { name: "Start listening" }).click();
    await expect(page.locator(".note-name")).toHaveText(note);
    const svg = page.locator(".staff-graphic svg");
    const notehead = ".vf-staff-note-current .vf-notehead text";
    await expect(svg.locator(notehead).first()).toBeAttached();
    const { center, height } = await svg.evaluate((element: SVGSVGElement, selector) => {
      const viewBox = element.viewBox.baseVal;
      const head = element.querySelector<SVGTextElement>(selector)!;
      return { center: head.y.baseVal.getItem(0).value - viewBox.y, height: viewBox.height };
    }, notehead);
    // VexFlow positions this roughly 10-unit notehead by its center.
    expect(center - 5).toBeGreaterThanOrEqual(0);
    expect(center + 5).toBeLessThanOrEqual(height);
  });
}

test("continues working after network loss and leaves reloads to the deployment", async ({ page }) => {
  await page.addInitScript(() => {
    const sourceContext = new AudioContext();
    const destination = sourceContext.createMediaStreamDestination();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve(destination.stream),
    });
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Start listening" })).toBeVisible();
  expect(await page.evaluate(async () => ({
    cacheKeys: await caches.keys(),
    registrations: await navigator.serviceWorker.getRegistrations(),
    controlled: navigator.serviceWorker.controller !== null,
  }))).toEqual({ cacheKeys: [], registrations: [], controlled: false });

  let offlineRequests = 0;
  page.on("request", () => { offlineRequests += 1; });
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await page.locator(".preferences > summary").press("Enter");
  await page.getByLabel(/^Instrument/).selectOption("b-flat-trumpet");
  await expect(page.getByRole("status").filter({ hasText: "Preference saved on this device." })).toBeVisible();
  expect(offlineRequests).toBe(0);

  await page.getByRole("button", { name: "Stop listening" }).click();
  expect(await page.evaluate(async () => ({
    cacheKeys: await caches.keys(),
    registrations: await navigator.serviceWorker.getRegistrations(),
  }))).toEqual({ cacheKeys: [], registrations: [] });
  await page.context().setOffline(false);
  const reloadRequests: string[] = [];
  const serviceWorkerResponses: boolean[] = [];
  page.on("request", (request) => { reloadRequests.push(request.url()); });
  page.on("response", (response) => { serviceWorkerResponses.push(response.fromServiceWorker()); });
  await page.reload();
  await expect(page.locator(".preferences > summary")).toContainText("B-flat trumpet");
  expect(reloadRequests.some((url) => url === `${new URL(page.url()).origin}/`)).toBe(true);
  expect(reloadRequests.some((url) => /\/assets\/[^/]+\.[a-z0-9]+$/.test(new URL(url).pathname))).toBe(true);
  expect(serviceWorkerResponses).not.toContain(true);
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
});

test("keeps listening when advanced diagnostics cannot load offline", async ({ page }) => {
  await openWithSilentStream(page);
  await expect(page.locator(".staff-graphic svg")).toBeVisible();
  await page.getByRole("button", { name: "Start listening" }).click();
  const stop = page.getByRole("button", { name: "Stop listening" });
  await expect(stop).toBeVisible();
  await page.context().setOffline(true);
  await page.locator(".preferences > summary").press("Enter");
  await page.getByText("Advanced diagnostics", { exact: true }).click();
  const failed = page.waitForEvent("requestfailed", (request) => /\/SignalMonitor-[^/]+\.js$/.test(request.url()));
  await page.getByLabel("Show waveform and spectrum").check();
  await failed;

  await expect(page.getByRole("alert").filter({ hasText: "Signal monitor could not load" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
  await expect(page.locator(".staff-graphic svg")).toBeVisible();
  await stop.click();
  await expect(page.getByRole("button", { name: "Start listening" })).toBeVisible();
});

test("draws the signal monitor response from the current filters and bypass state", async ({ page }) => {
  await openWithSilentStream(page);
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.locator(".preferences > summary").press("Enter");
  await page.getByText("Advanced diagnostics", { exact: true }).click();
  await page.getByLabel("Show waveform and spectrum").check();
  const spectrum = page.locator(".signal-monitor-charts canvas").nth(1);
  // How far down the chart the amber response line reaches, or -1 before it is drawn.
  const responseDepth = () => spectrum.evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let lowest = -1;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - 208) < 8 && Math.abs(data[i + 1] - 120) < 8 && Math.abs(data[i + 2] - 32) < 8) {
        lowest = Math.floor(i / 4 / canvas.width) / canvas.height;
      }
    }
    return lowest;
  });
  await expect.poll(responseDepth).toBeGreaterThanOrEqual(0);
  expect(await responseDepth()).toBeLessThan(0.1);

  await page.getByRole("button", { name: "Add band-stop filter" }).click();
  await expect.poll(responseDepth).toBeGreaterThan(0.25);
  await page.getByLabel("Bypass all filters").check();
  await expect.poll(responseDepth).toBeLessThan(0.1);
  await page.getByLabel("Bypass all filters").uncheck();
  await expect.poll(responseDepth).toBeGreaterThan(0.25);
});

test("shows a recoverable staff error when the renderer chunk fails", async ({ page }) => {
  const rendererChunk = "**/vexflowGrandStaffRenderer-*.js";
  await page.route(rendererChunk, (route) => route.abort());
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto("/");

  await expect(page.getByRole("alert").filter({ hasText: "Staff notation could not load" })).toBeVisible();
  await expect(page.locator(".staff-graphic")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("button", { name: "Start listening" })).toBeVisible();
  await page.unroute(rendererChunk);
  await page.getByRole("button", { name: "Reload page" }).click();
  await expect(page.locator(".staff-graphic svg")).toBeVisible();
  expect(errors).toEqual([]);
});

test("progressively reveals settings and keeps instrument controls available during capture", async ({ page }) => {
  await page.addInitScript(() => {
    const sourceContext = new AudioContext();
    const destination = sourceContext.createMediaStreamDestination();
    let resolveMicrophoneAccess: ((stream: MediaStream) => void) | undefined;

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () =>
        new Promise<MediaStream>((resolve) => {
          resolveMicrophoneAccess = resolve;
        }),
    });
    Object.defineProperty(window, "resolveMicrophoneAccess", {
      configurable: true,
      value: () => resolveMicrophoneAccess?.(destination.stream),
    });
  });

  await page.goto("/");
  const settings = page.locator(".preferences > summary");
  await expect(settings).toContainText("Instrument and input settings");
  await expect(page.getByLabel(/^Instrument/)).not.toBeVisible();
  await expect(page.getByLabel("A4 reference pitch")).not.toBeVisible();
  await settings.press("Enter");
  await expect(page.getByLabel(/^Instrument/)).toBeVisible();
  await expect(page.getByLabel("A4 reference pitch")).toHaveValue("440");
  await expect(page.getByLabel("A4 reference pitch")).toHaveAttribute("min", "415");
  await expect(page.getByLabel("A4 reference pitch")).toHaveAttribute("max", "466");
  const instrument = page.getByLabel(/^Instrument/);
  const roomCalibration = page.getByRole("button", { name: "Calibrate room noise" });
  await expect(roomCalibration).toBeDisabled();

  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(instrument).toBeEnabled();
  await expect(page.getByRole("status").filter({ hasText: "Changes apply immediately." })).toBeVisible();

  await page.evaluate(() => (window as typeof window & { resolveMicrophoneAccess(): void }).resolveMicrophoneAccess());
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await expect(instrument).toBeEnabled();
  await expect(roomCalibration).toBeEnabled();
  await roomCalibration.click();
  await expect(page.getByText("The room is already below the detector noise threshold. Calibration is not needed.")).toBeVisible({ timeout: 3_000 });

  await page.getByRole("button", { name: "Stop listening" }).click();
  await expect(roomCalibration).toBeDisabled();
  await expect(instrument).toBeEnabled();
  await expect(page.getByText("Concert instruments show concert notation. Transposing instruments show their written notation. Changes apply immediately.")).toBeVisible();
});

test("keeps instrument settings available after microphone startup fails", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
    });
  });

  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  await page.getByRole("button", { name: "Start listening" }).click();

  await expect(page.getByText("Microphone access was denied. Allow access and try again.")).toBeVisible();
  await expect(page.getByLabel(/^Instrument/)).toBeEnabled();
  await expect(page.getByRole("group", { name: "Input filters" })).toBeVisible();
});

test("cancels queued microphone startup and releases the late stream without a duplicate request", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { requests: 0, stops: 0 };
    let resolveRequest: ((stream: MediaStream) => void) | undefined;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => {
        state.requests += 1;
        return new Promise<MediaStream>((resolve) => { resolveRequest = resolve; });
      },
    });
    Object.assign(window, {
      lifecycleState: state,
      resolveCanceledRequest: () => resolveRequest?.({
        getTracks: () => [{ stop: () => { state.stops += 1; } }],
      } as MediaStream),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.getByRole("button", { name: "Cancel starting" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel starting" }).click();
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.getByRole("button", { name: "Cancel starting" }).click();
  await expect(page.getByText("Microphone startup canceled. No audio session is active.")).toBeVisible();
  await page.evaluate(async () => {
    (window as typeof window & { resolveCanceledRequest(): void }).resolveCanceledRequest();
    // Drain the permission response and any queued start before checking the request count.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  await expect.poll(() => page.evaluate(() => (window as typeof window & { lifecycleState: { stops: number } }).lifecycleState.stops)).toBe(1);
  expect(await page.evaluate(() => (window as typeof window & { lifecycleState: { requests: number } }).lifecycleState.requests)).toBe(1);
});

test("detects pitch after canceling two starts while the permission prompt is open", async ({ page }) => {
  await page.addInitScript(() => {
    let requests = 0;
    let releasePermission!: () => void;
    const permission = new Promise<void>((resolve) => { releasePermission = resolve; });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        requests += 1;
        await permission;
        const context = new AudioContext({ sampleRate: 48_000 });
        const destination = context.createMediaStreamDestination();
        const tone = context.createOscillator();
        tone.frequency.value = 220;
        tone.connect(destination);
        tone.start();
        await context.resume();
        return destination.stream;
      },
    });
    Object.assign(window, { releasePermission, microphoneRequests: () => requests });
  });

  await page.goto("/");
  for (const name of ["Start listening", "Cancel starting", "Start listening", "Cancel starting", "Start listening"]) {
    await page.getByRole("button", { name }).click();
  }
  await page.evaluate(() => {
    const microphone = window as typeof window & { releasePermission(): void; microphoneRequests(): number };
    if (microphone.microphoneRequests() !== 1) throw new Error("Expected one pending microphone request");
    microphone.releasePermission();
  });
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await expect(page.getByLabel("Detected pitch").locator(".note-name")).toHaveText("A3");
});

test("can stop a paused microphone session after returning to the page", async ({ page }) => {
  await page.addInitScript(() => {
    const { stream } = new AudioContext().createMediaStreamDestination();
    class CaptureContext extends EventTarget {
      static current: CaptureContext | undefined;
      readonly sampleRate = 48_000;
      state: AudioContextState = "running";
      constructor() { super(); CaptureContext.current = this; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() { return { fftSize: 4_096, getFloatTimeDomainData() {}, disconnect() {} }; }
      close() { this.state = "closed"; return Promise.resolve(); }
    }
    Object.defineProperty(window, "AudioContext", { configurable: true, value: CaptureContext });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve(stream),
    });
    Object.assign(window, {
      trackState: () => stream.getAudioTracks()[0].readyState,
      deliverRunningEvent: () => CaptureContext.current?.dispatchEvent(new Event("statechange")),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();
  const stop = page.getByRole("button", { name: "Stop listening" });
  await expect(stop).toBeVisible();
  await page.evaluate(() => {
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  const resume = page.getByRole("button", { name: "Resume listening" });
  await expect(resume).toBeVisible();
  // Startup's queued running notification can arrive after a visibility pause.
  await page.evaluate(() =>
    (window as typeof window & { deliverRunningEvent(): void }).deliverRunningEvent());
  await expect(resume).toBeVisible();
  const trackState = () => page.evaluate(() =>
    (window as typeof window & { trackState(): MediaStreamTrackState }).trackState());
  expect(await trackState()).toBe("live");
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(page.getByRole("button", { name: "Start listening" })).toBeVisible();
  expect(await trackState()).toBe("ended");
});

for (const order of ["a device change", "a context suspension"] as const) {
  test(`keeps a changed-input pause through a late running event, starting with ${order}`, async ({ page }) => {
    await page.addInitScript(() => {
      class CaptureContext extends EventTarget {
        static current: CaptureContext | undefined;
        readonly sampleRate = 48_000;
        state: AudioContextState = "running";
        constructor() { super(); CaptureContext.current = this; }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createAnalyser() { return { fftSize: 4_096, getFloatTimeDomainData() {}, disconnect() {} }; }
        close() { this.state = "closed"; return Promise.resolve(); }
        change(state: AudioContextState) { this.state = state; this.dispatchEvent(new Event("statechange")); }
      }
      let deviceId = "first";
      const track = Object.assign(new EventTarget(), {
        readyState: "live" as MediaStreamTrackState,
        stop() { this.readyState = "ended"; },
        getSettings: () => ({ deviceId }),
      });
      Object.defineProperty(window, "AudioContext", { configurable: true, value: CaptureContext });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] }),
      });
      Object.assign(window, {
        changeDevice: () => {
          deviceId = "second";
          navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
        },
        changeContext: (state: AudioContextState) => CaptureContext.current?.change(state),
      });
    });

    type DeviceWindow = typeof window & { changeDevice(): void; changeContext(state: AudioContextState): void };
    await page.goto("/");
    await page.getByRole("button", { name: "Start listening" }).click();
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
    if (order === "a context suspension") {
      await page.evaluate(() => (window as DeviceWindow).changeContext("suspended"));
    }
    await page.evaluate(() => (window as DeviceWindow).changeDevice());
    const resume = page.getByRole("button", { name: "Resume listening" });
    await expect(resume).toBeVisible();
    await page.evaluate(() => (window as DeviceWindow).changeContext("running"));
    await expect(resume).toBeVisible();
    await expect(page.getByText("The microphone route changed. Resume listening to continue.")).toBeVisible();
    await resume.click();
    await expect(resume).toBeHidden();
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  });
}

type LifecycleEventName = "hidden" | "device" | "suspended" | "running";

async function openWithLifecycleControls(page: Page) {
  await page.addInitScript(() => {
    class CaptureContext extends EventTarget {
      static current: CaptureContext | undefined;
      readonly sampleRate = 48_000;
      state: AudioContextState = "running";
      constructor() { super(); CaptureContext.current = this; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() { return { fftSize: 4_096, getFloatTimeDomainData() {}, disconnect() {} }; }
      close() { this.state = "closed"; return Promise.resolve(); }
      resume() {
        return new Promise<void>((resolve) => {
          controls.finishResume = () => { this.state = "running"; resolve(); };
          if (!controls.holdResume) controls.finishResume();
        });
      }
      override addEventListener(type: string, listener: EventListener) {
        super.addEventListener(type, listener);
        if (controls.suspendOnListen) this.change("suspended");
      }
      change(state: AudioContextState) { this.state = state; this.dispatchEvent(new Event("statechange")); }
    }
    let deviceId = "first";
    const track = Object.assign(new EventTarget(), {
      readyState: "live" as MediaStreamTrackState,
      stop() { this.readyState = "ended"; },
      getSettings: () => ({ deviceId }),
    });
    const setVisibility = (value: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const controls = {
      holdResume: false,
      suspendOnListen: false,
      finishResume: () => {},
      setVisibility,
      emit(event: LifecycleEventName) {
        if (event === "hidden") setVisibility("hidden");
        else if (event === "device") {
          deviceId = "second";
          navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
        } else CaptureContext.current?.change(event);
      },
    };
    Object.assign(window, { lifecycle: controls });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: CaptureContext });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] }),
    });
  });
  await page.goto("/");
}

type LifecycleWindow = typeof window & { lifecycle: {
  holdResume: boolean;
  suspendOnListen: boolean;
  finishResume(): void;
  setVisibility(value: DocumentVisibilityState): void;
  emit(event: LifecycleEventName): void;
} };

const emit = (page: Page, event: LifecycleEventName) =>
  page.evaluate((name) => (window as LifecycleWindow).lifecycle.emit(name), event);

function orderings(events: readonly LifecycleEventName[]): LifecycleEventName[][] {
  return events.flatMap((event) => [
    [event],
    ...orderings(events.filter((other) => other !== event)).map((rest) => [event, ...rest]),
  ]);
}

// Every ordering of every non-empty subset. A hidden page or a changed input stays paused
// until Resume; only a context suspension may recover through a running event.
for (const sequence of orderings(["hidden", "device", "suspended", "running"])) {
  const contextEvents = sequence.filter((event) => event === "suspended" || event === "running");
  const paused = sequence.includes("hidden") || sequence.includes("device") || contextEvents.at(-1) === "suspended";

  test(`${paused ? "stays paused" : "keeps listening"} after ${sequence.join(", ")}`, async ({ page }) => {
    await openWithLifecycleControls(page);
    await page.getByRole("button", { name: "Start listening" }).click();
    const stop = page.getByRole("button", { name: "Stop listening" });
    const resume = page.getByRole("button", { name: "Resume listening" });
    await expect(stop).toBeVisible();
    for (const event of sequence) await emit(page, event);
    await expect(stop).toBeVisible();
    await expect(resume).toBeVisible({ visible: paused });
    if (!paused) return;
    await page.evaluate(() => (window as LifecycleWindow).lifecycle.setVisibility("visible"));
    await resume.click();
    await expect(resume).toBeHidden();
  });
}

test("stays stopped through late lifecycle events", async ({ page }) => {
  await openWithLifecycleControls(page);
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.getByRole("button", { name: "Stop listening" }).click();
  const start = page.getByRole("button", { name: "Start listening" });
  await expect(start).toBeVisible();
  for (const event of ["suspended", "hidden", "device", "running"] as const) await emit(page, event);
  await expect(start).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume listening" })).toBeHidden();
});

for (const reason of ["suspended", "device"] as const) {
  test(`stays paused when the page is hidden while Resume is pending after ${reason}`, async ({ page }) => {
    await openWithLifecycleControls(page);
    await page.getByRole("button", { name: "Start listening" }).click();
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
    await emit(page, "suspended");
    if (reason === "device") await emit(page, "device");
    const resume = page.getByRole("button", { name: "Resume listening" });
    await page.evaluate(() => { (window as LifecycleWindow).lifecycle.holdResume = true; });
    await resume.click();
    await emit(page, "hidden");
    await page.evaluate(() => (window as LifecycleWindow).lifecycle.finishResume());
    await expect(page.locator("#listening-status")).toHaveText("Listening paused while the page was in the background. Resume listening to continue.");
    await expect(resume).toBeVisible();
  });
}

test("stays paused when a hidden page is suspended during startup", async ({ page }) => {
  await openWithLifecycleControls(page);
  await emit(page, "hidden");
  await page.evaluate(() => { (window as LifecycleWindow).lifecycle.suspendOnListen = true; });
  await page.getByRole("button", { name: "Start listening" }).click();
  const resume = page.getByRole("button", { name: "Resume listening" });
  await expect(resume).toBeVisible();
  await emit(page, "running");
  await expect(resume).toBeVisible();
});

test("resumes a suspended context and recovers repeatedly from simulated device loss", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { requests: 0, stops: 0, closes: 0, resumes: 0 };
    let currentTrack: (EventTarget & { readyState: MediaStreamTrackState; stop(): void }) | undefined;
    class TestTrack extends EventTarget {
      readyState: MediaStreamTrackState = "live";
      stop() { state.stops += 1; this.readyState = "ended"; }
      end() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
    }
    class TestAudioContext extends EventTarget {
      static current: TestAudioContext | undefined;
      readonly sampleRate = 48_000;
      state: AudioContextState = "running";
      constructor() { super(); TestAudioContext.current = this; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() {
        let sample = 0;
        return {
          fftSize: 4_096,
          frequencyBinCount: 2_048,
          minDecibels: -100,
          maxDecibels: -30,
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let index = 0; index < frame.length; index += 1) {
              frame[index] = Math.sin((2 * Math.PI * 261.625565 * (sample + index)) / 48_000);
            }
            sample += frame.length;
          },
          getFloatFrequencyData(frame: Float32Array) { frame.fill(-100); },
        };
      }
      resume() { state.resumes += 1; this.state = "running"; this.dispatchEvent(new Event("statechange")); return Promise.resolve(); }
      close() { state.closes += 1; this.state = "closed"; return Promise.resolve(); }
      suspendForTest() { this.state = "suspended"; this.dispatchEvent(new Event("statechange")); }
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => {
        state.requests += 1;
        currentTrack = new TestTrack();
        return Promise.resolve({ getTracks: () => [currentTrack] } as unknown as MediaStream);
      },
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
    Object.assign(window, {
      lifecycleState: state,
      suspendAudio: () => TestAudioContext.current?.suspendForTest(),
      endTrack: () => (currentTrack as TestTrack | undefined)?.end(),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await expect(page.getByLabel("Detected pitch").locator(".note-name")).toHaveText("C4", { timeout: 10_000 });
  await page.evaluate(() => (window as typeof window & { suspendAudio(): void }).suspendAudio());
  await expect(page.getByRole("button", { name: "Resume listening" })).toBeVisible();
  await expect(page.getByRole("figure", { name: "Grand staff with a 10-second pitch history showing current concert pitch C4 on the treble staff" })).toBeVisible();
  await page.getByRole("button", { name: "Resume listening" }).click();
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();

  for (const expectedRequests of [2, 3]) {
    await page.evaluate(() => (window as typeof window & { endTrack(): void }).endTrack());
    await expect(page.getByText("The microphone disconnected. Connect it and try again.")).toBeVisible();
    // A redraw of the same notation gets new generated ids.
    const notation = async () => (await page.locator(".staff-graphic").innerHTML()).replace(/ id="vf-[^"]*"/g, "");
    const frozenNotation = await notation();
    await page.waitForTimeout(200);
    expect(await notation()).toBe(frozenNotation);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export history" }).click(),
    ]);
    const exported = await readFile(await download.path(), "utf8");
    expect(exported).toContain(",false,concert,");
    expect(exported).not.toContain(",true,concert,");
    await page.getByRole("button", { name: "Start listening" }).click();
    await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
    await expect(page.getByLabel("Detected pitch").locator(".note-name")).toHaveText("C4", { timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => (window as typeof window & { lifecycleState: { requests: number } }).lifecycleState.requests)).toBe(expectedRequests);
  }

  await page.getByRole("button", { name: "Stop listening" }).click();
  const counts = await page.evaluate(() => (window as typeof window & {
    lifecycleState: { requests: number; stops: number; closes: number; resumes: number };
  }).lifecycleState);
  expect(counts).toEqual({ requests: 3, stops: 3, closes: 3, resumes: 1 });
});

test("keeps settings usable on a small screen and restores saved preferences", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  await page.getByLabel(/^Instrument/).selectOption("b-flat-trumpet");
  await page.getByLabel("A4 reference pitch").press("ArrowRight");
  await page.getByLabel("A4 reference pitch").press("ArrowRight");
  await expect(page.getByLabel("A4 reference pitch")).toHaveValue("442");
  await expect(page.getByRole("status").filter({ hasText: "Preference saved on this device." })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("live-staff.preferences"))).toBe(
    '{"a4Hz":442,"instrumentId":"b-flat-trumpet","targetInstrumentId":"off","mainsHumFrequency":"off","inputFilters":[]}',
  );

  await page.reload();
  await expect(page.locator(".preferences > summary")).toContainText("B-flat trumpet");
  await page.locator(".preferences > summary").press("Enter");
  await expect(page.getByLabel(/^Instrument/)).toHaveValue("b-flat-trumpet");
  await expect(page.getByLabel("A4 reference pitch")).toHaveValue("442");
});

test("migrates a legacy concert-display preference and renders the B-flat trumpet's written staff", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "live-staff.preferences",
      JSON.stringify({ instrumentId: "b-flat-trumpet", pitchDisplay: "concert", mainsHumFrequency: "off" }),
    );

    class TestAudioContext {
      readonly sampleRate = 44_100;
      readonly state = "running";

      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }

      createAnalyser() {
        let sample = 0;
        return {
          fftSize: 0,
          connect() {},
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let index = 0; index < frame.length; index += 1) {
              frame[index] = Math.sin((2 * Math.PI * 261.625565 * (sample + index)) / 44_100);
            }
            sample += frame.length;
          },
        };
      }

      close() {
        return Promise.resolve();
      }
    }

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [] }),
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
  });

  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  await expect(page.getByLabel(/^Instrument/)).toHaveValue("b-flat-trumpet");
  await expect(page.getByRole("group", { name: "History spacing" })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", { name: /concert|written/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Start listening" }).click();

  await expect(page.getByLabel("Detected pitch").getByText("D4", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Written pitch for B-flat trumpet", { exact: true })).toBeVisible();
  await expect(page.getByRole("figure", { name: "Grand staff with a 10-second pitch history showing current written pitch for B-flat trumpet D4 on the treble staff" })).toBeVisible();
  await expect(page.locator(".staff-graphic svg")).toHaveCount(1);
  await expect(page.getByText("Written pitch for B-flat trumpet: D4. Treble staff.")).toBeVisible();
  await expect(page.getByText("Pitch reference")).toBeVisible();
  await page.getByText("Pitch reference").click();
  await expect(page.getByText("Sounding concert pitch: C4")).toBeVisible();
  await expect(page.getByText(/Pitch history, oldest to newest: D4, current, treble staff\./)).toBeAttached();
  await expect(page.locator(".vf-staff-note-current")).toHaveCount(1);
  const writtenCurrentX = await page.locator(".vf-staff-note-current").getAttribute("data-note-x");

  await page.getByLabel(/^Instrument/).selectOption("concert");
  await expect(page.getByLabel("Detected pitch").getByText("C4", { exact: true })).toBeVisible();
  await expect(page.getByText(/Pitch history, oldest to newest: C4, current, treble staff\./)).toBeAttached();
  await expect(page.getByLabel("Detected pitch").getByText("Concert pitch", { exact: true })).toBeVisible();
  await expect(page.getByRole("figure", { name: "Grand staff with a 10-second pitch history showing current concert pitch C4 on the treble staff" })).toBeVisible();
  await expect(page.locator(".vf-staff-note-current")).toHaveAttribute("data-note-x", writtenCurrentX!);
  await expect(page.getByText("Pitch reference")).toHaveCount(0);
});

test("compares a saved target written pitch derived from concert pitch on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    if (localStorage.getItem("live-staff.preferences") === null) {
      localStorage.setItem(
        "live-staff.preferences",
        JSON.stringify({ instrumentId: "b-flat-trumpet", mainsHumFrequency: "off", inputFilters: [] }),
      );
    }

    class TestAudioContext {
      readonly sampleRate = 44_100;
      readonly state = "running";

      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }

      createAnalyser() {
        let sample = 0;
        return {
          fftSize: 0,
          connect() {},
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let index = 0; index < frame.length; index += 1) {
              frame[index] = Math.sin((2 * Math.PI * 261.625565 * (sample + index)) / 44_100);
            }
            sample += frame.length;
          },
        };
      }

      close() {
        return Promise.resolve();
      }
    }

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [] }),
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
  });

  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  const target = page.getByLabel("Compare with target instrument");
  await expect(target).toHaveValue("off");
  await expect(target).toHaveAccessibleDescription("Shows the target pitch as text beside your staff. No target staff is rendered. Target choice is saved on this device.");
  await expect(target.locator('option[value="tuba"]')).toHaveCount(1);
  await expect(target.locator('option[value="viola"]')).toHaveCount(0);
  await expect(page.getByText(/^Target /)).toHaveCount(0);
  await target.selectOption("eb-alto-saxophone");
  await expect(page.getByText("Target written pitch for E-flat alto saxophone: --")).toBeVisible();

  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.getByLabel("Detected pitch").getByText("D4", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Target written pitch for E-flat alto saxophone: A4")).toBeVisible();
  const comparison = page.locator(".staff-display .staff-target-pitch");
  await expect(comparison).toHaveCount(1);
  expect((await comparison.boundingBox())!.y).toBeLessThan(720);
  await expect(page.locator(".note-display .staff-target-pitch")).toHaveCount(0);
  await expect(page.locator(".staff-graphic svg")).toHaveCount(1);

  await page.getByLabel(/^Instrument/).selectOption("concert");
  await expect(page.getByLabel("Detected pitch").getByText("C4", { exact: true })).toBeVisible();
  await expect(page.getByText("Target written pitch for E-flat alto saxophone: A4")).toBeVisible();

  await target.selectOption("concert-pitch");
  await expect(page.getByText("Target concert pitch: C4")).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBe(dimensions.clientWidth);

  await target.selectOption("off");
  await expect(page.getByText(/^Target /)).toHaveCount(0);
  await target.selectOption("f-horn");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("live-staff.preferences") ?? "{}").targetInstrumentId)).toBe("f-horn");
  await page.reload();
  await page.locator(".preferences > summary").press("Enter");
  await expect(page.getByLabel("Compare with target instrument")).toHaveValue("f-horn");
});

test("advances completed proportional history while holding the next note", async ({ page }) => {
  await page.clock.install();
  await openWithSyntheticTone(page, 220);
  await page.getByRole("radio", { name: "Proportional time" }).check();
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.locator(".note-name")).toHaveText("A3");
  await page.evaluate(() => {
    (window as Window & { syntheticTone: { hz: number } }).syntheticTone.hz = 330;
  });
  await expect(page.locator(".note-name")).toHaveText("E4");
  const completed = page.locator(".vf-staff-note-history");
  await expect(completed).toHaveCount(1);
  const readHistory = async () => {
    const spoken = await page.locator("figcaption .visually-hidden").textContent();
    return {
      x: Number(await completed.getAttribute("data-note-x")),
      age: Number(spoken?.match(/A3, bass staff, about (\d+) seconds old/)?.[1]),
    };
  };
  const first = await readHistory();
  await page.clock.runFor(3_000);
  const later = await readHistory();
  expect(later.x).toBeLessThan(first.x);
  expect(later.age).toBeGreaterThan(first.age);
  await expect(page.locator(".note-name")).toHaveText("E4");
});

test("freezes stopped history across inactive time and clears it after restart", async ({ page }) => {
  await page.addInitScript(() => {
    class TestAudioContext {
      static sessions = 0;
      readonly sampleRate = 44_100;
      readonly state = "running";
      readonly session = ++TestAudioContext.sessions;

      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }

      createAnalyser() {
        const silent = this.session > 1;
        let sample = 0;
        return {
          fftSize: 0,
          connect() {},
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            if (silent) {
              frame.fill(0);
              return;
            }
            for (let index = 0; index < frame.length; index += 1) {
              frame[index] = Math.sin((2 * Math.PI * 220 * (sample + index)) / 44_100);
            }
            sample += frame.length;
          },
        };
      }

      close() {
        return Promise.resolve();
      }
    }

    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [] }),
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
  });

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();

  await expect(page.getByLabel("Detected pitch").getByText("A3", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("figure", { name: "Grand staff with a 10-second pitch history showing current concert pitch A3 on the bass staff" })).toBeVisible();
  await expect(page.getByText("Concert pitch: A3. Bass staff.")).toBeVisible();
  await expect(page.locator(".staff-graphic svg")).toHaveCount(1);
  const current = page.locator(".vf-staff-note-current");
  const initialX = await current.getAttribute("data-note-x");
  await page.waitForTimeout(500);
  await expect(current).toHaveAttribute("data-note-x", initialX!);

  await page.getByRole("button", { name: "Stop listening" }).click();
  await expect(page.getByRole("figure", { name: "Grand staff with a 10-second pitch history showing current concert pitch A3 on the bass staff" })).toBeVisible();
  await expect(page.getByText(/Pitch history, oldest to newest: A3, current, bass staff\./)).toBeAttached();
  await expect(page.locator(".vf-staff-notation-layer")).toHaveCount(1);
  const frozenNotation = await page.locator(".staff-graphic").innerHTML();
  await page.waitForTimeout(250);
  expect(await page.evaluate(async () => {
    const notation = document.querySelector(".staff-graphic svg")!;
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    observer.observe(notation, { attributes: true, childList: true, subtree: true });
    await new Promise((resolve) => window.setTimeout(resolve, 1_100));
    observer.disconnect();
    return mutations;
  })).toBe(0);
  await page.clock.install();
  await page.clock.fastForward(60_000);
  expect(await page.locator(".staff-graphic").innerHTML()).toBe(frozenNotation);

  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await page.clock.fastForward(1_000);
  await expect(page.getByRole("figure", { name: "Grand staff with an empty 10-second pitch history" })).toBeVisible();
  await expect(page.getByLabel("Detected pitch").locator(".note-name")).toHaveText("--");
});

test("retunes live and exports frozen history at the reference used to detect it", async ({ page }) => {
  await page.addInitScript(() => {
    class TestAudioContext {
      readonly sampleRate = 44_100;
      readonly state = "running";
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createAnalyser() {
        let sample = 0;
        return {
          fftSize: 0,
          connect() {},
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let index = 0; index < frame.length; index += 1) {
              frame[index] = Math.sin((2 * Math.PI * 220 * (sample + index)) / 44_100);
            }
            sample += frame.length;
          },
        };
      }
      close() {
        return Promise.resolve();
      }
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve({ getTracks: () => [] }),
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
  });

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Export history" })).toBeDisabled();

  await page.getByRole("button", { name: "Start listening" }).click();
  const detectedPitch = page.getByLabel("Detected pitch").locator(".note-name");
  await expect(detectedPitch).toHaveText("A3", { timeout: 10_000 });
  await page.locator(".preferences > summary").press("Enter");
  const reference = page.getByRole("slider", { name: "A4 reference pitch" });
  await reference.press("End");
  await expect(reference).toHaveValue("466");
  await expect(detectedPitch).toHaveText("G#3");
  await page.getByRole("button", { name: "Stop listening" }).click();

  await reference.press("ArrowLeft");
  await expect(reference).toHaveValue("465");
  await page.getByLabel(/^Instrument/).selectOption("b-flat-trumpet");
  await page.getByLabel("Format").selectOption("csv");

  const exportRequests: string[] = [];
  page.on("request", (request) => { exportRequests.push(request.url()); });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export history" }).click(),
  ]);

  expect(download.suggestedFilename()).toBe("live-staff-pitch-history.csv");
  const contents = await readFile(await download.path(), "utf8");
  expect(contents).toContain("concert_midi,concert_pitch,written_midi,written_pitch");
  const rows = contents.trimEnd().split("\n");
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatch(/^56,G#3,58,B-flat3,/);
  expect(rows[1]).toContain(",b-flat-trumpet,B-flat trumpet,written,466,");
  expect(rows[1]).toMatch(/,\d[\d.]*,\d[\d.]*,false,b-flat-trumpet,/);
  expect(contents).not.toMatch(/"(?:tempo|bpm|beatsPerMinute|timeSignature)"/);
  await expect(page.getByRole("status").filter({ hasText: "Downloaded to this device. Nothing was uploaded." })).toBeVisible();
  expect(exportRequests).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("renders idle notation and updates the listening control within budget", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const requestUrls: string[] = [];
  page.on("request", (request) => requestUrls.push(request.url()));

  await page.goto("/");
  await expect(page.getByRole("figure", { name: "Grand staff with an empty 10-second pitch history" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start listening" })).toBeVisible();
  await expect(page.getByText("Past 10s · event history · current")).toBeVisible();
  await page.getByRole("radio", { name: "Proportional time" }).check();
  await expect(page.getByText("Past 10s · proportional time · current")).toBeVisible();
  await page.getByRole("radio", { name: "Event spacing" }).check();
  await expect(page.getByText("Past 10s · event history · current")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.waitForTimeout(250);

  await expect(page.locator(".staff-graphic svg")).toHaveCount(1);
  expect(requestUrls.some((url) => url.includes("vexflowGrandStaffRenderer"))).toBe(true);

  const interactionDuration = await page.evaluate(async () => {
    const status = document.querySelector("#listening-status")!;
    const start = performance.now();

    return await new Promise<number>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("Listening state did not update.")), 100);
      const observer = new MutationObserver(() => {
        if (status.textContent === "Requesting microphone access...") {
          window.clearTimeout(timeout);
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });

      observer.observe(status, { childList: true, characterData: true, subtree: true });
      (document.querySelector("button") as HTMLButtonElement).click();
    });
  });

  expect(interactionDuration).toBeLessThan(100);
});

test("disables notation fading when reduced motion is requested", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".staff-graphic svg")).toHaveCount(1);

  expect(await page.evaluate(() => {
    const ruleTarget = document.createElement("g");
    ruleTarget.classList.add("vf-staff-note-history");
    document.querySelector(".staff-graphic svg")!.append(ruleTarget);
    return getComputedStyle(ruleTarget).transitionDuration;
  })).toBe("1e-05s");
});

test("keeps signal monitoring opt-in, bounded, accessible, and immediately stoppable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    const counters = { microphoneRequests: 0, spectrumReads: 0 };
    class TestAudioContext {
      readonly sampleRate = 48_000;
      readonly state = "running";
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() {
        return {
          fftSize: 4_096,
          frequencyBinCount: 2_048,
          minDecibels: -100,
          maxDecibels: -30,
          disconnect() {},
          getFloatTimeDomainData(frame: Float32Array) {
            for (let index = 0; index < frame.length; index += 1) frame[index] = Math.sin(index / 12) * 0.2;
          },
          getFloatFrequencyData(frame: Float32Array) {
            counters.spectrumReads += 1;
            frame.fill(-90);
            frame[5] = -42;
            frame[6] = -45;
          },
        };
      }
      close() { return Promise.resolve(); }
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => {
        counters.microphoneRequests += 1;
        return Promise.resolve({ getTracks: () => [{ stop() {} }] });
      },
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: TestAudioContext });
    Object.defineProperty(window, "signalMonitorCounters", { configurable: true, value: counters });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Signal monitor" })).toHaveCount(0);
  await page.locator(".preferences > summary").press("Enter");
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => (window as typeof window & { signalMonitorCounters: { spectrumReads: number } }).signalMonitorCounters.spectrumReads)).toBe(0);

  await page.getByText("Advanced diagnostics").click();
  const toggle = page.getByLabel("Show waveform and spectrum");
  await toggle.check();
  await expect(page.getByRole("heading", { name: "Signal monitor" })).toBeVisible();
  await expect(page.getByText(/raw microphone input/)).toBeVisible();
  await expect(page.getByText(/Raw spectrum and filter response/)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-describedby", "signal-monitor-guidance");
  const measurementStart = await page.evaluate(() => ({
    timestamp: performance.now(),
    reads: (window as typeof window & { signalMonitorCounters: { spectrumReads: number } }).signalMonitorCounters.spectrumReads,
  }));
  await page.waitForTimeout(1_050);
  const measurementEnd = await page.evaluate(() => ({
    timestamp: performance.now(),
    reads: (window as typeof window & { signalMonitorCounters: { spectrumReads: number } }).signalMonitorCounters.spectrumReads,
  }));
  const measuredReads = measurementEnd.reads - measurementStart.reads;
  expect(measuredReads).toBeGreaterThan(0);
  expect(measuredReads).toBeLessThanOrEqual(Math.ceil((measurementEnd.timestamp - measurementStart.timestamp) / 100));
  expect(await page.evaluate(() => (window as typeof window & { signalMonitorCounters: { microphoneRequests: number } }).signalMonitorCounters.microphoneRequests)).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const canvasHeight = await page.locator(".signal-monitor canvas").first().evaluate((canvas) => ({
    actual: canvas.height,
    expected: Math.round(canvas.clientHeight * Math.min(devicePixelRatio, 2)),
  }));
  expect(canvasHeight.actual).toBe(canvasHeight.expected);

  await toggle.uncheck();
  const readsAtDisable = await page.evaluate(() => (window as typeof window & { signalMonitorCounters: { spectrumReads: number } }).signalMonitorCounters.spectrumReads);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as typeof window & { signalMonitorCounters: { spectrumReads: number } }).signalMonitorCounters.spectrumReads)).toBe(readsAtDisable);
  await expect(page.getByRole("heading", { name: "Signal monitor" })).toHaveCount(0);
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]) {
  test(`keeps the idle core experience in the ${viewport.name} first viewport`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.locator(".staff-graphic svg")).toHaveCount(1);

    const core = [
      page.getByRole("heading", { name: "Live Staff" }),
      page.getByRole("button", { name: "Start listening" }),
      page.getByRole("figure", { name: "Grand staff with an empty 10-second pitch history" }),
      page.getByRole("region", { name: "Detected pitch" }),
      page.locator(".preferences > summary"),
    ];
    for (const element of core) {
      await expect(element).toBeInViewport({ ratio: 1 });
    }

    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scrollWidth).toBe(dimensions.clientWidth);
    await page.screenshot({ path: testInfo.outputPath(`idle-${viewport.name}.png`), fullPage: true });
  });
}

test("edits four bounded filters without pointer input and keeps mobile controls accessible", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  const add = page.getByRole("button", { name: "Add band-stop filter" });
  await add.press("Enter");
  const frequency = page.getByRole("slider", { name: "Band-stop 1 frequency" });
  await expect(frequency).toHaveAttribute("aria-valuetext", "60 hertz");
  await frequency.press("ArrowRight");
  await expect(frequency).toHaveValue("61");
  await page.getByLabel("Band-stop 1 width").selectOption("30");
  await page.getByRole("slider", { name: "Band-stop 1 reduction" }).press("ArrowRight");
  await expect(page.getByText("21 dB", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Bypass all filters")).toBeEnabled();

  await add.click();
  await add.click();
  await add.click();
  await expect(add).toBeDisabled();
  await expect(page.getByRole("group", { name: /Band-stop/ })).toHaveCount(4);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const touchHeight = await page.getByRole("button", { name: "Remove filter" }).first().evaluate((element) => element.getBoundingClientRect().height);
  expect(touchHeight).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(page.getByRole("group", { name: /Band-stop/ })).toHaveCount(0);
});

test("keeps keyboard focus nearby when a control removes or disables itself", async ({ page }) => {
  await openWithSyntheticTone(page, 220);
  await page.locator(".preferences > summary").press("Enter");
  const add = page.getByRole("button", { name: "Add band-stop filter" });

  await add.press("Enter");
  await page.getByRole("button", { name: "Remove filter" }).press("Enter");
  await expect(add).toBeFocused();

  await add.press("Enter");
  await page.getByRole("button", { name: "Reset filters" }).press("Enter");
  await expect(add).toBeFocused();

  await page.getByRole("button", { name: "Start listening" }).click();
  const calibrate = page.getByRole("button", { name: /Calibrat/ });
  await calibrate.press("Enter");
  await expect(calibrate).toHaveAttribute("aria-disabled", "true");
  await expect(calibrate).toBeFocused();
  await expect(page.getByRole("button", { name: "Calibrate room noise" })).toHaveAttribute("aria-disabled", "false");
  await expect(calibrate).toBeFocused();
});

test("reports that a filter change cleared room noise calibration", async ({ page }) => {
  await openWithSyntheticTone(page, 220);
  await page.getByRole("button", { name: "Start listening" }).click();
  await page.locator(".preferences > summary").press("Enter");
  await page.getByRole("button", { name: "Calibrate room noise" }).click();
  await page.getByLabel("Bypass all filters").click();
  await expect(page.locator("#listening-status")).toHaveText("The filter change cleared room noise calibration. Calibrate again if needed.");
});

test("keeps each filter checkbox on the line of its label", async ({ page }) => {
  await page.goto("/");
  await page.locator(".preferences > summary").press("Enter");
  await page.getByRole("button", { name: "Add band-stop filter" }).click();
  for (const label of await page.locator("label.filter-toggle").all()) {
    await expect(label).toHaveCSS("display", "flex");
  }
});

for (const viewportWidth of [1280, 320]) {
  test(`keeps spectrum labels from overprinting at ${viewportWidth}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewportWidth, height: 800 });
    await page.addInitScript(() => {
      const sourceContext = new AudioContext();
      const destination = sourceContext.createMediaStreamDestination();
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => Promise.resolve(destination.stream),
      });
      // The boxes of the labels in the latest spectrum drawing.
      const boxes: { text: string; left: number; right: number; y: number }[] = [];
      Object.assign(window, { spectrumLabels: boxes });
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
        if (/^(\d+k|20|50|100|50 Hz|60 Hz)$/.test(text)) {
          const stale = boxes.findIndex((box) => box.text === text);
          if (stale !== -1) boxes.splice(stale, 1);
          boxes.push({ text, left: x, right: x + this.measureText(text).width, y });
        }
        fillText.call(this, text, x, y);
      };
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Start listening" }).click();
    await page.locator(".preferences > summary").press("Enter");
    await page.getByText("Advanced diagnostics", { exact: true }).click();
    await page.getByLabel("Show waveform and spectrum").check();
    const read = () => page.evaluate(() => (window as unknown as { spectrumLabels: { text: string; left: number; right: number; y: number }[] }).spectrumLabels);
    await expect.poll(async () => (await read()).map((box) => box.text)).toEqual(expect.arrayContaining(["50 Hz", "60 Hz", "20k"]));
    const boxes = await read();
    const overlaps = boxes.flatMap((a, index) => boxes.slice(index + 1)
      .filter((b) => a.y === b.y && a.left < b.right && b.left < a.right)
      .map((b) => `${a.text} over ${b.text}`));
    expect(overlaps).toEqual([]);
  });
}

test("reserves the staff's space before the renderer arrives on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/vexflowGrandStaffRenderer-*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const noteTop = () => page.locator(".note-display").evaluate((element) => element.getBoundingClientRect().top);
  const before = await noteTop();
  release();
  await expect(page.locator(".staff-graphic svg")).toBeVisible();
  expect(Math.abs(await noteTop() - before)).toBeLessThanOrEqual(1);
});

test("loads without a failed request", async ({ page }) => {
  await page.goto("/");
  const href = await page.locator('link[rel="icon"]').getAttribute("href", { timeout: 1_000 });
  expect((await page.request.get(new URL(href!, page.url()).href)).headers()["content-type"]).toBe("image/svg+xml");
});

test("starts paused when the page was hidden during the permission prompt", async ({ page }) => {
  await openWithSyntheticTone(page, 220);
  await page.evaluate(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: (constraints: MediaStreamConstraints) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        return getUserMedia(constraints);
      },
    });
  });
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(page.locator("#listening-status")).toHaveText("Listening paused while the page was in the background. Resume listening to continue.");
  await expect(page.getByRole("button", { name: "Resume listening" })).toBeVisible();
});

test("draws every staff glyph from the shipped music font subset", async ({ page }) => {
  const bundle = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: { entry: "src/notation/vexflowGrandStaffRenderer.ts", formats: ["iife"], name: "staffRenderer" },
    },
  });
  const [{ output }] = bundle as Extract<typeof bundle, unknown[]>;
  await page.goto("/");
  await page.addScriptTag({ content: output[0].code });
  const drawn = await page.evaluate(async () => {
    const { renderGrandStaff, musicFontReady } = (window as unknown as {
      staffRenderer: typeof import("../../src/notation/vexflowGrandStaffRenderer");
    }).staffRenderer;
    await musicFontReady;
    const element = document.createElement("div");
    document.body.append(element);
    const codepoints = new Set<number>();
    for (const preference of ["sharp", "flat"] as const) {
      for (let midi = 0; midi <= 127; midi += 1) {
        // The altered note followed by its natural covers cancellation signs.
        const history = [midi, midi - 1, midi + 1, midi].map((concertMidi, index) =>
          ({ concertMidi, onsetMs: index * 100, endMs: index * 100 + 50 }));
        renderGrandStaff(element, undefined, undefined, preference, 600, history, 500);
        for (const text of element.querySelectorAll("svg text")) {
          for (const character of text.textContent ?? "") codepoints.add(character.codePointAt(0)!);
        }
      }
    }
    return [...codepoints].sort((first, second) => first - second)
      .map((codepoint) => `U+${codepoint.toString(16).toUpperCase().padStart(4, "0")}`);
  });
  const listed = JSON.parse(await readFile("src/notation/musicFont/glyphs.json", "utf8")) as Record<string, string>;
  // An unlisted glyph would render blank, and an unused one is dead weight.
  expect(drawn).toEqual(Object.keys(listed).sort());
});

test("loads a staff renderer with only the music font it draws with", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".staff-graphic svg")).toBeVisible();
  const bytes = await page.evaluate(() => performance.getEntriesByType("resource")
    .filter((entry) => /\/vexflowGrandStaffRenderer-[^/]+\.js$/.test(entry.name))
    .map((entry) => (entry as PerformanceResourceTiming).encodedBodySize));
  expect(bytes).toHaveLength(1);
  expect(bytes[0]).toBeGreaterThan(0);
  expect(bytes[0]).toBeLessThan(500 * 1024);
});
