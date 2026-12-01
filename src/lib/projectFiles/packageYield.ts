/** Yield between entries without a timer that can be throttled in a hidden window. */
export function yieldPackageWork(): Promise<void> {
  if (typeof MessageChannel === "undefined") return new Promise(resolve => window.setTimeout(resolve, 0));
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
