import { test } from "node:test";
import assert from "node:assert/strict";
import { downloadHolidayText, systemProxy } from "../src/lib/download";

const settings = "<dictionary> {\n HTTPSEnable : 1\n HTTPSProxy : 127.0.0.1\n HTTPSPort : 7890\n}";

test("GUI downloads use the enabled system HTTPS proxy and keep TLS verification", async () => {
  let called = false;
  const text = await downloadHolidayText(
    "https://example.com/2026.json",
    async (file, args, timeout) => {
      if (file === "/usr/sbin/scutil") return settings;
      called = true;
      assert.equal(file, "/usr/bin/curl");
      assert.equal(args[args.indexOf("--proxy") + 1], "http://127.0.0.1:7890");
      assert.equal(args[args.indexOf("--url") + 1], "https://example.com/2026.json");
      assert.equal(args.includes("--insecure"), false);
      assert.equal(args[args.indexOf("--proto-redir") + 1], "=https");
      assert.ok(timeout <= 10000);
      return '{"year":2026}';
    },
    {},
  );
  assert.ok(called);
  assert.equal(text, '{"year":2026}');
});

test("existing environment proxies take precedence over macOS proxy settings", async () => {
  const calls: { file: string; args: string[] }[] = [];
  await downloadHolidayText(
    "https://example.com/2026.json",
    async (file, args) => {
      calls.push({ file, args });
      return "{}";
    },
    { HTTPS_PROXY: "http://proxy.example:8080" },
  );
  assert.deepEqual(
    calls.map(({ file }) => file),
    ["/usr/bin/curl"],
  );
  assert.equal(calls[0].args.includes("--proxy"), false);
});

test("disabled or malformed system proxies do not create a proxy URL", () => {
  assert.equal(systemProxy(settings.replace("HTTPSEnable : 1", "HTTPSEnable : 0")), undefined);
  assert.equal(systemProxy(settings.replace("7890", "99999")), undefined);
  assert.equal(systemProxy(settings.replace("127.0.0.1", "bad/host")), undefined);
  assert.equal(systemProxy(settings.replace("127.0.0.1", "::1")), "http://[::1]:7890");
});
