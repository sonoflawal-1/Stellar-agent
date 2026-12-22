import assert from "node:assert/strict";
import test from "node:test";
import { EventHub } from "./events.js";

test("EventHub replays events newer than Last-Event-ID", () => {
  const hub = new EventHub(0, 100);
  hub.publish({ id: 10, type: "contract" });
  hub.publish({ id: 11, type: "contract" });
  hub.publish({ id: 12, type: "contract" });

  const replay = hub.getBufferedEvents("10");
  assert.deepEqual(replay.map((event) => event.id), [11, 12]);
});

test("EventHub replay falls back to all buffered events for unknown IDs", () => {
  const hub = new EventHub();
  hub.publish({ id: "a", type: "contract" });
  hub.publish({ id: "b", type: "contract" });

  assert.equal(hub.getBufferedEvents("missing").length, 2);
});
