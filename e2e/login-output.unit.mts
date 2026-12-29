import assert from "node:assert/strict";
import test from "node:test";
import { askWhichAccount, readLoginOutput, screenText } from "../src/lib/login-output.ts";

const E = "\x1b";
test("the Codex code shows when Windows moves the cursor instead of printing spaces", () => {
    const raw = `${E}[2J${E}[HFollow these steps${E}[5;1H1. Open this link${E}[7;4H${E}[94mhttps://auth.openai.com/codex/device${E}[m${E}[10;1H2. Enter this one-time code${E}[90m (expires in 15 minutes)${E}[11;1H${E}[94m${E}[3CTAV6-W55NZ${E}[90m${E}[13;1HContinue only if you started this`;
    const out = readLoginOutput("codex", raw);
    assert.deepEqual([out.url, out.deviceCode, out.expiresMin], ["https://auth.openai.com/codex/device", "TAV6-W55NZ", 15]);
    assert.equal(readLoginOutput("codex", "https://auth.openai.com/codex/device\r\nEnter this one-time code: ABCD-EFGH\r\n").deviceCode, "ABCD-EFGH");
});

test("the Google link ends where the next line of the screen starts", () => {
    const raw = `Open this link in a browser to log in with Google:${E}[3;1H  https://accounts.google.com/o/oauth2/auth?client_id=a&prompt=consent&state=X${E}[6;1HThen paste the authorization code`;
    const { url, failed, loggedIn } = readLoginOutput("antigravity", raw);
    assert.equal(url, "https://accounts.google.com/o/oauth2/auth?client_id=a&prompt=consent&state=X");
    assert.deepEqual([failed, loggedIn], [null, false]);
    const asked = new URL(askWhichAccount(url!));
    assert.equal(asked.searchParams.get("prompt"), "select_account consent");
    assert.equal(asked.searchParams.get("state"), "X");
    assert.equal(askWhichAccount("https://auth.openai.com/codex/device"), "https://auth.openai.com/codex/device");
});

test("a sequence cut in half leaves nothing behind, and results are read", () => {
    assert.equal(screenText(`abc${E}[1`), "abc");
    assert.equal(screenText(`${E}]0;title\x07abc${E}`), "abc");
    assert.equal(readLoginOutput("antigravity", "couldn't log in: token exchange failed\r\n").failed, "couldn't log in: token exchange failed");
    assert.equal(readLoginOutput("antigravity", "Logged in as a@b.c.").loggedIn, true);
});
