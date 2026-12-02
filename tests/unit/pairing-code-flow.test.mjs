import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  preserveOfficialPairingCode,
  displayOfficialPairingCode,
  waitForSocketOpen,
  requestPairingCodeSafe,
} from "../../dist/lib/pairing-code.mjs";

test("القيمة الصحيحة تُعاد كما أرجعتها WhatsApp دون uppercase أو شرطة", () => {
  const official = "aB12cD34";
  assert.equal(preserveOfficialPairingCode(official), official);
  assert.equal(displayOfficialPairingCode(official), official);
  assert.throws(() => preserveOfficialPairingCode("AB12-CD34"), /invalid pairing code/);
  assert.throws(() => preserveOfficialPairingCode("short"), /invalid pairing code/);
});

test("حدث connecting وحده لا يكفي؛ QR أو open فقط يطلقان انتظار الجاهزية", async () => {
  const ev = new EventEmitter();
  const sock = { ev, ws: { readyState: null } };
  const pending = waitForSocketOpen(sock, 100, 0);
  ev.emit("connection.update", { connection: "connecting" });
  const early = await Promise.race([
    pending.then(() => "settled"),
    new Promise((resolve) => setTimeout(() => resolve("waiting"), 10)),
  ]);
  assert.equal(early, "waiting");
  ev.emit("connection.update", { qr: "server-issued-qr" });
  assert.equal(await pending, true);
});

test("عند توفر Baileys waitForSocketOpen لا يُستدعى طلب الكود قبل فتح WS", async () => {
  let release;
  let requests = 0;
  const opened = new Promise((resolve) => { release = resolve; });
  const sock = {
    ws: { readyState: null },
    waitForSocketOpen: () => opened,
    requestPairingCode: async () => { requests++; return "aB12cD34"; },
  };
  const flow = (async () => {
    assert.equal(await waitForSocketOpen(sock, 100, 0), true);
    return requestPairingCodeSafe(sock, "249960506662", { tries: 1, gapMs: 0 });
  })();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(requests, 0);
  release();
  assert.equal(await flow, "aB12cD34");
  assert.equal(requests, 1);
});

test("أرضية الخمس ثوانٍ تُنتظر مرة واحدة بعد جاهزية السوكت", async () => {
  const ev = new EventEmitter();
  const sock = { ev, ws: { readyState: null } };
  const startedAt = Date.now();
  const pending = waitForSocketOpen(sock, 500, 50);
  ev.emit("connection.update", { qr: "server-issued-qr" });
  assert.equal(await pending, true);
  assert.ok(Date.now() - startedAt >= 45);
  sock.ws.readyState = 1;
  const secondStartedAt = Date.now();
  assert.equal(await waitForSocketOpen(sock, 500, 50), true);
  assert.ok(Date.now() - secondStartedAt < 20);
});

test("إعادة المحاولة تبقى على نفس socket وتُرجع الكود الرسمي في المحاولة الناجحة", async () => {
  let attempts = 0;
  const sock = {
    requestPairingCode: async () => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("Timed Out"), { statusCode: 408 });
      return "aB12cD34";
    },
  };
  const code = await requestPairingCodeSafe(sock, "249960506662", {
    tries: 3,
    gapMs: 0,
    sleep: async () => {},
  });
  assert.equal(code, "aB12cD34");
  assert.equal(attempts, 2);
});

test("رفض socket بكود 401 لا يعيد المحاولة ولا يعيد استخدام كود سابق", async () => {
  let attempts = 0;
  const sock = {
    requestPairingCode: async () => {
      attempts++;
      throw Object.assign(new Error("rejected"), { statusCode: 401 });
    },
  };
  await assert.rejects(
    () => requestPairingCodeSafe(sock, "249960506662", { tries: 8, gapMs: 0, sleep: async () => {} }),
    /rejected/,
  );
  assert.equal(attempts, 1);
});

test("socket القديم لا يستدعي requestPairingCode بعد تغيّر هوية الجلسة", async () => {
  let attempts = 0;
  const sock = { requestPairingCode: async () => { attempts++; return "aB12cD34"; } };
  await assert.rejects(
    () => requestPairingCodeSafe(sock, "249960506662", { isActive: () => false, tries: 3, gapMs: 0, sleep: async () => {} }),
    /no longer active/,
  );
  assert.equal(attempts, 0);
});
