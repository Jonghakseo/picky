import { describe, expect, it } from "vitest";
import type { ComponentChildren, VNode } from "preact";

import { MAIN_ROOM_ID } from "../../../src/remote/constants";
import type { RemoteRoom } from "../../../src/remote/protocol";
import { PickleGlyph, PickyMark } from "../ui/icons";
import { RoomAvatar } from "./RoomListScreen";

function room(overrides: Partial<RemoteRoom>): RemoteRoom {
  return {
    id: "s-1",
    kind: "pickle",
    title: "피클",
    status: "running",
    unread: true,
    pinned: false,
    archived: false,
    groupIds: [],
    pendingQuestion: false,
    backgroundTasks: 0,
    ...overrides,
  };
}

/** Component types and element classes in the avatar's tree. */
function drawn(node: ComponentChildren, out: { types: unknown[]; classes: string[] } = { types: [], classes: [] }) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) drawn(child, out);
    return out;
  }
  const vnode = node as VNode<{ children?: ComponentChildren; class?: string }>;
  out.types.push(vnode.type);
  if (typeof vnode.props?.class === "string") out.classes.push(...vnode.props.class.split(" "));
  drawn(vnode.props?.children, out);
  return out;
}

describe("room list avatars", () => {
  it("draws Picky's face for the Picky room, not the Pickle glyph", () => {
    const avatar = drawn(RoomAvatar({ room: room({ id: MAIN_ROOM_ID, kind: "main" }), scheduled: false }));
    expect(avatar.types).toContain(PickyMark);
    expect(avatar.types).not.toContain(PickleGlyph);
    // Like the Mac's Picky mark: the unread dot, no running ring.
    expect(avatar.classes).toContain("avatar-unread");
    expect(avatar.classes).not.toContain("avatar-ring");
  });

  it("keeps the Pickle glyph and its running ring for a Pickle room", () => {
    const avatar = drawn(RoomAvatar({ room: room({}), scheduled: false }));
    expect(avatar.types).toContain(PickleGlyph);
    expect(avatar.types).not.toContain(PickyMark);
    expect(avatar.classes).toContain("avatar-ring");
  });
});
