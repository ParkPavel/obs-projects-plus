import { ScannerCamera } from "../scannerCamera";

function mediaStream() {
  const track = Object.assign(new EventTarget(), { stop: jest.fn() });
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
}

const getUserMedia = jest.fn<Promise<MediaStream>, []>();
const mediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
let camera: ScannerCamera;
let video: HTMLVideoElement;
let unavailable: jest.Mock;
let hidden: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  getUserMedia.mockReset();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
  video = document.createElement("video");
  jest.spyOn(video, "readyState", "get").mockReturnValue(2);
  jest.spyOn(video, "play").mockResolvedValue(undefined);
  unavailable = jest.fn();
  camera = new ScannerCamera(video, unavailable);
});

afterEach(() => {
  camera.dispose();
  if (mediaDevices) Object.defineProperty(navigator, "mediaDevices", mediaDevices);
  else Reflect.deleteProperty(navigator, "mediaDevices");
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function waitForPermission() {
  let allow!: (stream: MediaStream) => void;
  getUserMedia.mockReturnValueOnce(new Promise(resolve => { allow = resolve; }));
  return allow;
}

it("switches to the selected camera, stops the previous track and tolerates a rejected focus hint", async () => {
  const first = mediaStream();
  const next = mediaStream();
  const applyConstraints = jest.fn().mockRejectedValue(new Error("not available"));
  Object.assign(next.track, { getCapabilities: () => ({ focusMode: ["continuous"] }), applyConstraints });
  Object.assign(next.stream, { getVideoTracks: () => [next.track] });
  const front = { kind: "videoinput", deviceId: "front", label: "Front" };
  const rear = { kind: "videoinput", deviceId: "rear", label: "Rear" };
  Object.assign(navigator.mediaDevices, { enumerateDevices: jest.fn().mockResolvedValue([front, rear, { kind: "audioinput", deviceId: "mic" }]) });
  getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(next.stream);
  await expect(camera.start(() => false)).resolves.toBe(true);
  await expect(camera.devices()).resolves.toEqual([front, rear]);
  await expect(camera.start(() => false, "rear")).resolves.toBe(true);
  expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: { deviceId: { exact: "rear" } } });
  expect(first.track.stop).toHaveBeenCalledTimes(1);
  expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ focusMode: "continuous" }] });
  expect(unavailable).not.toHaveBeenCalled();
});

it("refocuses a supported camera without restarting it and ignores a retired focus request", async () => {
  const { track, stream } = mediaStream();
  let finish!: () => void;
  const applyConstraints = jest.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  Object.assign(track, {
    getCapabilities: () => ({ focusMode: ["single-shot"] }),
    getConstraints: () => ({ facingMode: "environment" }),
    applyConstraints,
  });
  Object.assign(stream, { getVideoTracks: () => [track] });
  getUserMedia.mockResolvedValueOnce(stream);
  await camera.start(() => false);
  expect(camera.canRefocus).toBe(true);
  const result = camera.refocus();
  expect(applyConstraints).toHaveBeenCalledWith({ facingMode: "environment", focusMode: { exact: "single-shot" } });
  finish();
  await expect(result).resolves.toBe(true);
  expect(track.stop).not.toHaveBeenCalled();
  const retired = camera.refocus();
  camera.stop();
  finish();
  await expect(retired).resolves.toBeUndefined();
});

it("ignores duplicate starts during permission and continues after the permission prompt returns focus", async () => {
  const allow = waitForPermission();
  const { track, stream } = mediaStream();
  const scan = jest.fn(() => true);
  const start = camera.start(scan);
  window.dispatchEvent(new Event("blur"));
  await camera.start(scan);
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  allow(stream);
  await start;
  expect(video.srcObject).toBe(stream);
  jest.advanceTimersByTime(840);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(video.srcObject).toBeNull();
  expect(unavailable).not.toHaveBeenCalled();
});

it.each(["background", "switch source", "close", "blur"])("stops a stream obtained late after %s", async action => {
  const allow = waitForPermission();
  const { track, stream } = mediaStream();
  const start = camera.start(jest.fn());
  if (action === "close") camera.dispose();
  if (action === "switch source") camera.stop();
  if (action === "blur") window.dispatchEvent(new Event("blur"));
  if (action === "background") {
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockReturnValue(false);
  }
  allow(stream);
  await start;
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(video.play).not.toHaveBeenCalled();
});

it("retains the new stream when an earlier permission request resolves after switching sources", async () => {
  const allow = waitForPermission();
  const previous = mediaStream();
  const current = mediaStream();
  const first = camera.start(jest.fn());
  camera.stop();
  getUserMedia.mockResolvedValueOnce(current.stream);
  await camera.start(jest.fn());
  allow(previous.stream);
  await first;
  expect(previous.track.stop).toHaveBeenCalledTimes(1);
  expect(video.srcObject).toBe(current.stream);
  expect(current.track.stop).not.toHaveBeenCalled();
  current.track.dispatchEvent(new Event("ended"));
  expect(video.srcObject).toBeNull();
  expect(unavailable).toHaveBeenCalledTimes(1);
});

it("releases a failed playback and allows a later try", async () => {
  const first = mediaStream();
  const next = mediaStream();
  getUserMedia.mockRejectedValueOnce(new Error("Denied")).mockResolvedValueOnce(first.stream).mockResolvedValueOnce(next.stream);
  await camera.start(jest.fn());
  jest.mocked(video.play).mockRejectedValueOnce(new Error("Playback rejected"));
  await camera.start(jest.fn());
  expect(first.track.stop).toHaveBeenCalledTimes(1);
  expect(unavailable).toHaveBeenCalledTimes(2);
  await camera.start(jest.fn());
  expect(video.srcObject).toBe(next.stream);
  window.dispatchEvent(new Event("blur"));
  expect(next.track.stop).toHaveBeenCalledTimes(1);
  expect(video.srcObject).toBeNull();
});
