export class ScannerCamera {
  private generation = 0;
  private blurred = false;
  private disposed = false;
  private pending = false;
  private stream: MediaStream | undefined;
  private interval: number | undefined;
  private readonly document: Document;
  private readonly view: Window | null;

  constructor(private readonly video: HTMLVideoElement, private readonly unavailable: () => void) {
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

  async start(scan: () => boolean): Promise<void> {
    if (this.disposed || this.pending) return;
    this.stop();
    const view = this.view;
    if (!view?.navigator.mediaDevices?.getUserMedia || this.document.hidden) {
      this.unavailable();
      return;
    }
    const generation = this.generation;
    this.blurred = false;
    this.pending = true;
    try {
      const stream = await view.navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" } } });
      if (generation !== this.generation || this.document.hidden || this.blurred) {
        stream.getTracks().forEach(track => track.stop());
        if (generation === this.generation) this.unavailable();
        return;
      }
      this.stream = stream;
      stream.getTracks().forEach(track => track.addEventListener("ended", this.onEnded));
      this.video.srcObject = stream;
      this.video.hidden = false;
      await this.video.play();
      if (generation !== this.generation) return;
      this.interval = view.setInterval(() => {
        if (this.video.readyState < 2) return;
        try {
          if (scan()) this.stop();
        } catch {
          this.onEnded();
        }
      }, 280);
    } catch {
      if (generation === this.generation) this.onEnded();
    } finally {
      if (generation === this.generation) this.pending = false;
    }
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
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.document.removeEventListener("visibilitychange", this.onVisibility);
    this.view?.removeEventListener("blur", this.onBlur);
    this.view?.removeEventListener("focus", this.onFocus);
  }
}
