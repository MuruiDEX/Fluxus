const assert = require("node:assert/strict");
const { test } = require("node:test");
const { applicationOrigin, isAppPage } = require("./origin.cjs");

test("requires a configured HTTPS application origin", () => {
  assert.equal(applicationOrigin("https://fluxus.example/"), "https://fluxus.example");
  for (const value of [undefined, "http://fluxus.example", "https://fluxus.example/path",
    "https://user@fluxus.example", "https://fluxus.example?token=private", "file:///index.html"]) {
    assert.throws(() => applicationOrigin(value));
  }
});

test("blocks remote navigations and privileged protocols", () => {
  const origin = "https://fluxus.example";
  assert.equal(isAppPage("https://fluxus.example/settings", origin), true);
  for (const value of ["https://fluxus.example.attacker.example", "https://elsewhere.example",
    "https://user@fluxus.example", "file:///index.html", "javascript:close()", undefined]) {
    assert.equal(isAppPage(value, origin), false);
  }
});
