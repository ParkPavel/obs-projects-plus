import { render } from "@testing-library/svelte";
import SettingsMenuTabs from "./SettingsMenuTabs.svelte";

test("only consumes wheel input when the settings tabs actually scroll", () => {
  const { getByRole } = render(SettingsMenuTabs, { activeTab: "viewConfig" });
  const tabs = getByRole("tablist");
  let offset = 0;
  Object.defineProperty(tabs, "scrollLeft", {
    get: () => offset,
    set: (next: number) => { offset = Math.max(0, Math.min(40, next)); },
  });
  const wheel = (deltaY: number, ctrlKey = false) => {
    const event = new WheelEvent("wheel", { deltaY, ctrlKey, cancelable: true });
    tabs.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(20)).toBe(true);
  expect(offset).toBe(20);
  expect(wheel(20)).toBe(true);
  expect(wheel(20)).toBe(false);
  expect(wheel(-20, true)).toBe(false);
  expect(offset).toBe(40);
  expect(wheel(-20)).toBe(true);
  expect(offset).toBe(20);
});
