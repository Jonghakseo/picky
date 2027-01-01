/**
 * Files added while a waiting message is edited (room/RoomView.tsx, room/composer/Composer.tsx), for room-flow-check.mjs.
 *
 * A queued, held or timed message is edited with a picture added: the save carries the picture, and the composer gets back
 * exactly what it held before the edit. A refused save keeps the edit, a cancelled one drops it, and when the message goes
 * out first only what was not sent stays.
 */
const ROOM = "s-docs";
const DRAFT = "쓰던 글";
const AT = "2026-11-09T09:00:00.000Z";
const KINDS = [
  { kind: "queued", text: "대기 메시지", type: "session.queue.edit", waiting: { queuedFollowUps: [{ id: "w1", text: "대기 메시지", enqueuedAt: AT }] } },
  { kind: "held", text: "보류 메시지", type: "session.queue.edit", waiting: { heldInputs: [{ id: "w1", kind: "followUp", text: "보류 메시지", enqueuedAt: AT, heldAt: AT }] } },
  { kind: "timed", text: "시간 예약 메시지", type: "session.scheduled.edit", waiting: { scheduledMessages: [{ id: "w1", text: "시간 예약 메시지", dueAt: "2099-01-01T00:00:00.000Z", createdAt: AT }] } },
];
const NOTHING = { queuedFollowUps: [], heldInputs: [], scheduledMessages: [] };

const ATTACH = (name) => `(() => {
  const transfer = new DataTransfer();
  transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], ${JSON.stringify(name)}, { type: "image/png" }));
  const input = document.querySelector(".composer input[type=file]:not([capture])");
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
})()`;
const STATE = `(() => ({
  text: document.querySelector(".composer-editor").value,
  files: [...document.querySelectorAll(".composer-attachments .attachment-name")].map((n) => n.textContent),
  notes: [...document.querySelectorAll(".room-foot .composer-note")].map((n) => n.textContent),
  editing: document.querySelector(".composer-edit-cancel") !== null,
  edits: globalThis.__pickyDemo.control.editsMade(),
  sends: globalThis.__pickyDemo.control.sendsMade(),
}))()`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function checkScheduledEdits({ go, run, control, expect, sleep, type, wide }) {
  const setWaiting = (waiting) => control(`setWaiting(${JSON.stringify(ROOM)}, ${JSON.stringify({ ...NOTHING, ...waiting })})`);
  /** The room with a half-written message and its file, then the waiting message opened for editing. */
  const open = async ({ text, waiting }, viewport) => {
    await go(`/room/${ROOM}?demo=1`, viewport);
    await setWaiting(waiting);
    await run(type(DRAFT));
    await run(ATTACH("mine.png"));
    await sleep(300);
    await run(`(() => {
      const row = [...document.querySelectorAll(".steer, .scheduled-row")].find((n) => n.textContent.includes(${JSON.stringify(text)}));
      [...row.querySelectorAll("button")].find((n) => n.textContent === "수정").click();
    })()`);
    await sleep(150);
  };
  const add = async (name = "added.png") => {
    await run(ATTACH(name));
    await sleep(300);
  };
  const save = async () => {
    await run(`document.querySelector(".send-main").click()`);
    await sleep(350);
  };

  for (const item of KINDS) {
    await open(item);
    const begun = await run(STATE);
    expect(`edit ${item.kind}: the message's words alone, the draft and its file set aside`, begun.text === item.text && same(begun.files, []), begun);
    await add();
    await save();
    const saved = await run(STATE);
    const edit = saved.edits.at(-1);
    expect(`edit ${item.kind}: one save that carries the added file`, saved.edits.length === 1 && edit.type === item.type && edit.text === item.text && edit.uploadIds?.length === 1 && saved.sends === 0, saved);
    expect(`edit ${item.kind}: saved, the draft and its own file are back`, saved.text === DRAFT && same(saved.files, ["mine.png"]), saved);
  }

  const [queued] = KINDS;
  await open(queued);
  await run(type(""));
  await add();
  await save();
  const imageOnly = await run(STATE);
  expect("edit to a file alone: saved", imageOnly.edits.length === 1 && imageOnly.edits[0].text === "" && imageOnly.edits[0].uploadIds?.length === 1, imageOnly);

  await open(queued);
  await run(type("바꾼 글"));
  await add();
  await control("refuseNextEdit()");
  await save();
  const refused = await run(STATE);
  expect("edit refused: the words and the file stay in the edit", refused.text === "바꾼 글" && same(refused.files, ["added.png"]) && refused.editing, refused);
  await save();
  const retried = await run(STATE);
  expect("edit saved again: an edit with the file, not a new message", retried.edits.length === 2 && same(retried.edits[1], retried.edits[0]) && retried.sends === 0 && retried.text === DRAFT && same(retried.files, ["mine.png"]), retried);

  await open(queued);
  await run(type("바꾼 글"));
  await add();
  await run(`document.querySelector(".composer-edit-cancel")?.click()`);
  await sleep(150);
  const cancelled = await run(STATE);
  expect("edit cancelled: the draft and its own file are back, nothing sent", !cancelled.editing && cancelled.text === DRAFT && same(cancelled.files, ["mine.png"]) && cancelled.edits.length === 0, cancelled);

  await open(queued);
  await add();
  await setWaiting({});
  await sleep(200);
  const sentSame = await run(STATE);
  expect("sent during an edit, words unchanged: the file stays, the sent words do not", !sentSame.editing && sentSame.text === DRAFT && same(sentSame.files, ["added.png", "mine.png"]) && sentSame.notes.some((n) => n.includes("보내지 않았")), sentSame);

  await open(queued);
  await run(type("바꾼 글"));
  await add();
  await setWaiting({});
  await sleep(200);
  const sentChanged = await run(STATE);
  expect("sent during an edit, words changed: the words and the file stay", !sentChanged.editing && sentChanged.text === `바꾼 글\n${DRAFT}` && same(sentChanged.files, ["added.png", "mine.png"]) && sentChanged.notes.some((n) => n.includes("보내지 않았")), sentChanged);

  await open(queued);
  await setWaiting({});
  await sleep(200);
  const sentUntouched = await run(STATE);
  expect("sent during an edit, nothing changed: only the draft, and no word of unsent changes", sentUntouched.text === DRAFT && same(sentUntouched.files, ["mine.png"]) && sentUntouched.notes.length === 1 && !sentUntouched.notes[0].includes("보내지 않았"), sentUntouched);

  // Another row opened mid-edit, then deleted: neither takes the draft with it, and deleting is not "already sent".
  await open({ ...queued, waiting: { ...KINDS[0].waiting, ...KINDS[2].waiting } });
  await add();
  const press = (text, label) => run(`(() => {
    const row = [...document.querySelectorAll(".steer, .scheduled-row")].find((n) => n.textContent.includes(${JSON.stringify(text)}));
    [...row.querySelectorAll("button")].find((n) => n.textContent === ${JSON.stringify(label)}).click();
  })()`);
  await press(KINDS[2].text, "수정");
  await sleep(150);
  const switched = await run(STATE);
  expect("another message edited instead: its words alone", switched.text === KINDS[2].text && same(switched.files, []), switched);
  await add("second.png");
  await press(KINDS[2].text, "삭제");
  await sleep(300);
  const deleted = await run(STATE);
  expect("the message deleted during its edit: the draft and its own file are back", !deleted.editing && deleted.text === DRAFT && same(deleted.files, ["mine.png"]) && deleted.notes.length === 0, deleted);

  // The message goes out while its save is on the way: the refusal must not leave an edit of a message that is gone.
  await open(queued);
  await add();
  await control("holdEdits()");
  await save();
  await setWaiting({});
  await control("refuseNextEdit()");
  await control("settleEdits()");
  await sleep(200);
  const overtaken = await run(STATE);
  expect("sent while the save was on its way: the edit ends, the file stays", !overtaken.editing && overtaken.text === DRAFT && same(overtaken.files, ["added.png", "mine.png"]), overtaken);

  // A timed message leaves the list while its save is made; a wait that runs out just then does not mean it was sent.
  await open(KINDS[2]);
  await run(type("바꾼 글"));
  await control("holdEdits()");
  await save();
  await setWaiting({});
  await control(`refuseNextEdit("timeout")`);
  await control("settleEdits()");
  await sleep(200);
  const blinked = await run(STATE);
  await setWaiting(KINDS[2].waiting);
  await sleep(150);
  const returned = await run(STATE);
  await setWaiting({});
  await sleep(200);
  const unsure = await run(STATE);
  expect("timed save without an answer: the edit goes on when the message is back", blinked.editing && returned.editing && returned.text === "바꾼 글", { blinked, returned });
  expect("timed save without an answer, then sent: the words stay and nothing claims they were not sent", !unsure.editing && unsure.text === `바꾼 글\n${DRAFT}` && !unsure.notes.some((n) => n.includes("보내지 않았")), unsure);

  // The wide layout can open another room before the answer: that room's writing is not touched.
  await open(queued, wide);
  await add();
  await control("holdEdits()");
  await save();
  const other = `document.querySelector('.room-row[data-room-id="s-release"]').click()`;
  await run(other);
  await sleep(400);
  await control(`setWaiting("s-release", ${JSON.stringify({ ...NOTHING, queuedFollowUps: [{ id: "r1", text: "다른 방 메시지", enqueuedAt: AT }] })})`);
  await sleep(100);
  await press("다른 방 메시지", "수정");
  await sleep(150);
  const beside = await run(STATE);
  await run(`document.querySelector(".composer-edit-cancel")?.click()`);
  await run(type("다른 방 글"));
  await control("settleEdits()");
  await sleep(200);
  const elsewhere = await run(STATE);
  await run(`document.querySelector('.room-row[data-room-id="${ROOM}"]').click()`);
  await sleep(500);
  const back = await run(STATE);
  expect("another room opened while saving: its writing stays, and the first room has its draft again", beside.editing && beside.text === "다른 방 메시지" && elsewhere.text === "다른 방 글" && back.text === DRAFT, { beside, elsewhere, back });

  // The same without a save: the other room is already loaded, so its first render has its messages and this room's edit.
  await go(`/room/s-release?demo=1`, wide);
  await run(type("다른 방 글"));
  await run(`document.querySelector('.room-row[data-room-id="${ROOM}"]').click()`);
  await sleep(400);
  await setWaiting(queued.waiting);
  await sleep(100);
  await press(queued.text, "수정");
  await sleep(150);
  await run(other);
  await sleep(300);
  const moved = await run(STATE);
  expect("another room opened during an edit: its writing stays and nothing is said to be sent", moved.text === "다른 방 글" && !moved.editing && moved.notes.length === 0, moved);

  // A send refused after an edit began comes back to the draft, words and file together.
  await go(`/room/${ROOM}?demo=1`);
  await setWaiting(queued.waiting);
  await control("holdSends()");
  await run(type("실패할 글"));
  await add("failed.png");
  await save();
  await press(queued.text, "수정");
  await sleep(150);
  const locked = await run(`document.querySelector(".composer-editor").readOnly || document.querySelector(".composer-edit-cancel").disabled`);
  await control("settleSends(false)");
  await sleep(200);
  const during = { ...(await run(STATE)), locked };
  await run(`document.querySelector(".composer-edit-cancel").click()`);
  await sleep(150);
  const after = await run(STATE);
  expect("a send refused during an edit: not in the edit, and back in the draft with its file", !during.locked && during.text === queued.text && same(during.files, []) && after.text === "실패할 글" && same(after.files, ["failed.png"]), { during, after });
}
