import test from "node:test";
import assert from "node:assert/strict";
import {
  compareVersions,
  evaluateRuntimePoll,
  formatUpdateLast,
  isLongFailureMessage,
  isVersionAtLeast,
  markItemInProgress,
  pollRuntimeUpdate,
} from "../src/lib/runtime/updates-helper.ts";

function makeStatus(runtimeOverrides = {}) {
  return {
    checkedAt: "2026-12-22T14:00:00.000Z",
    activeSessions: 0,
    applying: null,
    cliAutoUpdate: { enabled: true },
    items: [
      {
        target: "runtime",
        current: "1.0.99",
        latest: "1.0.100",
        updateAvailable: true,
        source: "github:floqless/Floq",
        last: null,
        inProgress: false,
        ...runtimeOverrides,
      },
    ],
  };
}

test("compareVersions and isVersionAtLeast handle semver, prereleases, and git hashes", () => {
  assert.equal(compareVersions("1.0.100", "1.0.100"), 0);
  assert.ok(compareVersions("1.0.100", "1.0.99") > 0);
  assert.ok(compareVersions("1.0.100-rc.1", "1.0.100") < 0);
  assert.equal(isVersionAtLeast("1.0.100", "1.0.100"), true);
  assert.equal(isVersionAtLeast("1.0.101", "1.0.100"), true);
  assert.equal(isVersionAtLeast("v1.0.100", "1.0.100"), true);
  assert.equal(isVersionAtLeast("1.0.99", "1.0.100"), false);
  assert.equal(isVersionAtLeast("1.0.99 (abc1234)", "abc1234"), true);
  assert.equal(isVersionAtLeast("1.0.99 (old0000)", "abc1234"), false);
  assert.equal(isVersionAtLeast(null, "1.0.100"), false);
});

test("evaluateRuntimePoll ignores stale failure while in progress and detects new failure or success", () => {
  const prevFailure = {
    at: "2026-12-21T10:00:00.000Z",
    ok: false,
    from: "1.0.98",
    to: "1.0.99",
    message: "old error",
    automatic: false,
  };
  assert.deepEqual(
    evaluateRuntimePoll(makeStatus({ inProgress: true, last: prevFailure }), {
      targetVersion: "1.0.100",
      previousLastAt: prevFailure.at,
    }),
    { state: "pending" },
  );
  assert.deepEqual(
    evaluateRuntimePoll(makeStatus({ inProgress: false, last: prevFailure }), {
      targetVersion: "1.0.100",
      previousLastAt: prevFailure.at,
    }),
    { state: "pending" },
  );

  const newFailure = {
    at: "2026-12-22T14:05:00.000Z",
    ok: false,
    from: "1.0.99",
    to: "1.0.100",
    message: "no space left on device",
    automatic: false,
  };
  assert.deepEqual(
    evaluateRuntimePoll(makeStatus({ inProgress: false, last: newFailure }), {
      targetVersion: "1.0.100",
      previousLastAt: prevFailure.at,
    }),
    { state: "failed", message: "no space left on device" },
  );

  assert.deepEqual(
    evaluateRuntimePoll(makeStatus({ current: "1.0.100", updateAvailable: false, inProgress: false }), {
      targetVersion: "1.0.100",
      previousLastAt: prevFailure.at,
    }),
    { state: "succeeded", version: "1.0.100" },
  );
});

test("pollRuntimeUpdate tolerates connection errors during restart and resolves on new version", async () => {
  let clock = 0;
  let calls = 0;
  const seen = [];
  const res = await pollRuntimeUpdate({
    targetVersion: "1.0.100",
    previousLastAt: null,
    intervalMs: 5_000,
    timeoutMs: 60_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    onStatus: (s) => seen.push(s.items[0].current),
    poll: async () => {
      calls++;
      if (calls === 1) return makeStatus({ inProgress: true });
      if (calls <= 3) throw new Error("ECONNREFUSED");
      return makeStatus({ current: "1.0.100", updateAvailable: false, inProgress: false });
    },
  });
  assert.equal(res.state, "succeeded");
  assert.equal(res.version, "1.0.100");
  assert.equal(calls, 4);
  assert.deepEqual(seen, ["1.0.99", "1.0.100"]);
});

test("pollRuntimeUpdate resolves with failed when new last.ok is false", async () => {
  let clock = 0;
  const res = await pollRuntimeUpdate({
    targetVersion: "1.0.100",
    previousLastAt: null,
    intervalMs: 5_000,
    timeoutMs: 60_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    poll: async () =>
      makeStatus({
        inProgress: false,
        last: {
          at: "2026-12-22T14:01:00.000Z",
          ok: false,
          from: "1.0.99",
          to: "1.0.100",
          message: "pull access denied\nexit status 1",
          automatic: false,
        },
      }),
  });
  assert.equal(res.state, "failed");
  assert.equal(res.message, "pull access denied\nexit status 1");
});

test("pollRuntimeUpdate times out after deadline", async () => {
  let clock = 0;
  const res = await pollRuntimeUpdate({
    targetVersion: "1.0.100",
    previousLastAt: null,
    intervalMs: 5_000,
    timeoutMs: 12_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    poll: async () => makeStatus({ inProgress: true }),
  });
  assert.equal(res.state, "timeout");
  assert.equal(clock, 12_000);
});

test("formatUpdateLast handles ok, automatic, short failures, and expandable multi-line failures", () => {
  const fmtDate = () => "Dec 22, 14:00";

  const ok = formatUpdateLast(
    { at: "2026-12-22T14:00:00Z", ok: true, from: "2.1.0", to: "2.2.0", message: "Installed", automatic: true },
    fmtDate,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.automatic, true);
  assert.equal(ok.expandableDetail, null);
  assert.equal(ok.summary, "Last update (Dec 22, 14:00): 2.1.0 to 2.2.0. Installed");

  const shortFail = formatUpdateLast(
    { at: "2026-12-22T14:00:00Z", ok: false, from: "2.1.0", to: "2.2.0", message: "EACCES denied", automatic: false },
    fmtDate,
  );
  assert.equal(shortFail.ok, false);
  assert.equal(shortFail.expandableDetail, null);
  assert.equal(shortFail.summary, "Last update failed (Dec 22, 14:00) (2.1.0 to 2.2.0): EACCES denied");

  const multiLine = "step 1: pulling image\nstep 2: error: disk full";
  assert.equal(isLongFailureMessage(multiLine), true);
  const longFail = formatUpdateLast(
    { at: "2026-12-22T14:00:00Z", ok: false, from: "1.0.99", to: "1.0.100", message: multiLine, automatic: false },
    fmtDate,
  );
  assert.equal(longFail.summary, "Last update failed (Dec 22, 14:00) (1.0.99 to 1.0.100): step 1: pulling image");
  assert.equal(longFail.expandableDetail, multiLine);
});

test("markItemInProgress sets inProgress only on the matching target", () => {
  const base = makeStatus({ inProgress: false });
  const next = markItemInProgress(base, "runtime");
  assert.equal(next?.items[0].inProgress, true);
  assert.equal(markItemInProgress(null, "runtime"), null);
});
