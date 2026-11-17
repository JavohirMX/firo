import { expect, it, vi } from "vitest";

import { MIRO_COMPANION_EXPORT_SCRIPT } from "../miro/companionExport";

it("exports all board items cleanly via native JSON.stringify", async () => {
  const items = [
    { id: "note-1", type: "sticky_note", content: "Test note" },
    { id: "shape-1", type: "shape", shape: "rectangle" },
  ];
  const copy = vi.fn();
  const run = new (Object.getPrototypeOf(async () => {}).constructor)(
    "miro",
    "copy",
    MIRO_COMPANION_EXPORT_SCRIPT,
  );
  await run({ board: { get: async () => items } }, copy);
  expect(copy).toHaveBeenCalledOnce();
  const output = JSON.parse(copy.mock.calls[0][0]);
  expect(output).toEqual(items);
});
