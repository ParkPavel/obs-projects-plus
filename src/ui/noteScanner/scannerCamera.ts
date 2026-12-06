export class ScannerCamera {
  private generation = 0;
  private blurred = false;
  private disposed = false;
  private pending = false;
  private stream: MediaStream | undefined;
  private interval: number | undefined;
  private readonly document: Document;
  private readonly view: Window | null;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly unavailable: () => void,
    private readonly activationChanged: (active: boolean) => void = () => undefined,
  ) {
    this.document = video.ownerDocument;
    this.view = this.document.defaultView;
    this.document.addEventListener("visibilitychange", this.onVisibility);
    this.view?.addEventListener("blur", this.onBlur);
    this.view?.addEventListener("focus", this.onFocus);
  }

  private onVisibility = () => {
    if (this.document.hidden) this.stop();
  };

  private onBlur = () => {
    this.blurred = true;
    // The permission prompt can briefly take window focus. Let the pending
    // permission resolve, but reject its stream if focus has not returned.
    if (this.stream) this.stop();
  };

  private onFocus = () => { this.blurred = false; };

  get active(): boolean { return this.pending || Boolean(this.stream); }

  get canRefocus(): boolean { return this.refocusTrack() !== undefined; }

  async refocus(): Promise<boolean | undefined> {
    const track = this.refocusTrack();
    if (!track) return;
    const focus = { focusMode: { exact: "single-shot" } } as MediaTrackConstraints;
    let applied = true;
    try {
      await track.applyConstraints({ ...track.getConstraints?.(), ...focus });
    } catch { applied = false; }
    return this.refocusTrack() === track ? applied : undefined;
  }

  private refocusTrack(): MediaStreamTrack | undefined {
    if (this.pending) return;
    const track = this.stream?.getVideoTracks?.()[0];
    try {
      const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
      return capabilities?.focusMode?.includes("single-shot") ? track : undefined;
    } catch { return undefined; }
  }

  async devices(): Promise<MediaDeviceInfo[]> {
    try {
      const devices = await this.view?.navigator.mediaDevices?.enumerateDevices?.();
      return this.disposed ? [] : devices?.filter(device => device.kind === "videoinput" && device.deviceId) ?? [];
    } catch { return []; }
  }

  async start(scan: () => boolean, deviceId?: string): Promise<boolean> {
    if (this.disposed || this.pending) return false;
    this.stop();
    const view = this.view;
    if (!view?.navigator.mediaDevices?.getUserMedia || this.document.hidden) {
      this.unavailable();
      return false;
    }
    const generation = this.generation;
    this.blurred = false;
    this.pending = true;
    this.activationChanged(true);
    try {
      const video = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } };
      const stream = await view.navigator.mediaDevices.getUserMedia({ audio: false, video });
      if (generation !== this.generation || this.document.hidden || this.blurred) {
        stream.getTracks().forEach(track => track.stop());
        if (generation === this.generation) this.unavailable();
        return false;
      }
      this.stream = stream;
      stream.getTracks().forEach(track => track.addEventListener("ended", this.onEnded));
      for (const track of stream.getVideoTracks?.() ?? []) this.focusContinuously(track);
      this.video.srcObject = stream;
      this.video.hidden = false;
      await this.video.play();
      if (generation !== this.generation) return false;
      this.interval = view.setInterval(() => {
        if (this.video.readyState < 2) return;
        try {
          if (scan()) this.stop();
        } catch {
          this.onEnded();
        }
      }, 280);
      return true;
    } catch {
      if (generation === this.generation) this.onEnded();
      return false;
    } finally {
      if (generation === this.generation) {
        this.pending = false;
        this.activationChanged(this.active);
      }
    }
  }

  private focusContinuously(track: MediaStreamTrack): void {
    try {
      const capabilities = track.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
      if (!capabilities?.focusMode?.includes("continuous")) return;
      const focus = { focusMode: "continuous" } as MediaTrackConstraintSet & { focusMode: string };
      void track.applyConstraints({ advanced: [focus] }).catch(() => undefined);
    } catch { /* Focus is optional and must not interrupt capture. */ }
  }

  private onEnded = () => {
    this.stop();
    this.unavailable();
  };

  stop(): void {
    this.generation++;
    this.pending = false;
    this.view?.clearInterval(this.interval);
    this.interval = undefined;
    this.stream?.getTracks().forEach(track => {
      track.removeEventListener("ended", this.onEnded);
      track.stop();
    });
    this.stream = undefined;
    this.video.srcObject = null;
    this.video.hidden = true;
    this.activationChanged(false);
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.document.removeEventListener("visibilitychange", this.onVisibility);
    this.view?.removeEventListener("blur", this.onBlur);
    this.view?.removeEventListener("focus", this.onFocus);
  }
}
