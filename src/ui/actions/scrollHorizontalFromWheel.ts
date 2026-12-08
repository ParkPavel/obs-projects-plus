export function scrollHorizontalFromWheel(element: HTMLElement, event: WheelEvent): void {
  if (event.ctrlKey) return;
  const previous = element.scrollLeft;
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  element.scrollLeft += delta;
  if (element.scrollLeft !== previous) event.preventDefault();
}
