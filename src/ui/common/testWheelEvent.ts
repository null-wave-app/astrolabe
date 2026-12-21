// Happy DOM's WheelEvent inherits UIEvent and drops the mouse coordinates.
export function testWheelEvent(deltaY: number, clientX = 0, clientY = 0) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY });
  Object.defineProperties(event, { clientX: { value: clientX }, clientY: { value: clientY } });
  return event;
}
