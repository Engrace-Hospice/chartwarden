/**
 * CW-VM-01 weekly run #2 flagged two patterns in the agent guard that really are super-linear (Semgrep `detect-redos`): the decoder pattern
 * behind `eval "$(… | base64 -d)"` / `source <(zcat …)` and the `user@host:` alternative of the git push repository operand. Both backtrack
 * QUADRATICALLY on a crafted command line (seconds at 64 KB; the guard's hard deadline turns a hang into a refusal, so the cost was a denial of
 * the agent's own call, not a bypass). The fix bounds the input: past a length no real command reaches, the guard does not run the pattern and
 * asks, as it would for the decoder or the URL it cannot rule out.
 *
 * Each case pairs an adversarial string just AT the cap (the pattern still runs; its worst case must stay far under the budget) with one far
 * OVER it (the length check must answer at once; without the cap these strings cost 1 to 5 s). The budget is generous on purpose: this suite
 * runs under load, and a regression is seconds, not tens of milliseconds.
 */
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { MAX_DECODER_INPUT, decodesScript } from "../harness/download-script";
import { MAX_REPOSITORY_OPERAND, gitRemoteRuleVerdict } from "../harness/git-remote-rules";
import { decide } from "./helpers/guard-table";

const BUDGET_MS = 750;
/** Over the cap by a wide margin (16x the decoder cap): 64 KB, where the unbounded patterns cost seconds, not minutes. */
const OVER = 64 * 1024;

/** `unit` repeated to exactly `length` characters. */
const exactly = (unit: string, length: number): string =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
/** `head`, then `body` repeated to fill `length` characters. */
const headed = (head: string, body: string, length: number): string =>
  head + exactly(body, length - head.length);

function elapsedMs<T>(run: () => T): { readonly value: T; readonly ms: number } {
  const start = performance.now();
  const value = run();
  return { value, ms: performance.now() - start };
}

type Shape = readonly [name: string, build: (length: number) => string];

// One entry per measured quadratic shape, each built to an exact length and ending in `!` so it is never a decoder: a run of `basenc ` or
// `openssl enc ` words, ONE long option cluster (`-ddd…`), and a `|`/`;`-chained loop of the same decoder (a start inside every `\S+` token).
const DECODER_SHAPES: readonly Shape[] = [
  ["basenc words", (n) => `${exactly("basenc ", n - 1)}!`],
  ["openssl enc words", (n) => `${exactly("openssl enc ", n - 1)}!`],
  ["base64 option cluster", (n) => `${headed("base64 -", "d", n - 1)}!`],
  ["xxd option cluster", (n) => `${headed("xxd -", "r", n - 1)}!`],
  ["gzip option cluster", (n) => `${headed("gzip -", "d", n - 1)}!`],
  ["chained base64 loops", (n) => `${headed("base64 ", "-a|base64 ", n - 1)}!`],
  ["chained gzip loops", (n) => `${headed("gzip ", "-a;gzip ", n - 1)}!`],
];

describe("decodesScript is bounded on adversarial input", () => {
  it.each(DECODER_SHAPES)("%s at the cap runs the pattern and stays fast", (_name, build) => {
    const text = build(MAX_DECODER_INPUT);
    expect(text.length).toBe(MAX_DECODER_INPUT);
    const { value, ms } = elapsedMs(() => decodesScript(text));
    expect(ms).toBeLessThan(BUDGET_MS);
    expect(value).toBe(false);
  });

  it.each(DECODER_SHAPES)(
    "%s far over the cap is answered at once, as a decoder",
    (_name, build) => {
      const { value, ms } = elapsedMs(() => decodesScript(build(OVER)));
      expect(ms).toBeLessThan(BUDGET_MS);
      expect(value).toBe(true);
    },
  );

  it("still names every decoder and still lets everyday setup lines through", () => {
    for (const line of [
      "echo Y2F0IC5lbnY= | base64 -d",
      "base64 --decode <<< Y2F0",
      "xxd -r -p <<< 6c73",
      "openssl enc -d -aes-256-cbc -in x",
      "basenc --base64 -d x",
      "zcat x.gz",
      "gzip -dc x.gz",
    ])
      expect(decodesScript(line), line).toBe(true);
    for (const line of [
      "ssh-agent -s",
      "direnv hook bash",
      "kubectl completion bash",
      "base64 file.txt",
    ])
      expect(decodesScript(line), line).toBe(false);
  });

  it("reads a line that sits exactly at the cap, and treats one past it as a decoder", () => {
    const pad = (line: string, length: number): string => line + " ".repeat(length - line.length);
    expect(decodesScript(pad("base64 -d", MAX_DECODER_INPUT))).toBe(true);
    expect(decodesScript(pad("ssh-agent -s", MAX_DECODER_INPUT))).toBe(false);
    expect(decodesScript(pad("ssh-agent -s", MAX_DECODER_INPUT + 1))).toBe(true);
  });
});

// An operand of `@` runs with no colon: every `@` restarts a scan of the rest.
const REMOTE_SHAPES: readonly Shape[] = [
  ["at signs", (n) => exactly("@", n)],
  ["user@ runs", (n) => exactly("a@", n)],
  ["host@ runs", (n) => exactly("x.y@", n)],
];

describe("the git push repository operand is bounded on adversarial input", () => {
  it.each(REMOTE_SHAPES)("%s at the cap runs the pattern and stays fast", (_name, build) => {
    const operand = build(MAX_REPOSITORY_OPERAND);
    const { value, ms } = elapsedMs(() => gitRemoteRuleVerdict("push", [operand]));
    expect(ms).toBeLessThan(BUDGET_MS);
    // never the name `origin`, so it asks: for the URL/path reason or the other-name reason
    expect(value?.decision).toBe("ask");
  });

  it.each(REMOTE_SHAPES)(
    "%s far over the cap asks at once, with the URL reason",
    (_name, build) => {
      const { value, ms } = elapsedMs(() => gitRemoteRuleVerdict("push", [build(OVER)]));
      expect(ms).toBeLessThan(BUDGET_MS);
      expect(value).toEqual(gitRemoteRuleVerdict("push", ["https://elsewhere.example/x.git"]));
    },
  );

  it("keeps the decisions on ordinary operands", () => {
    expect(gitRemoteRuleVerdict("push", ["origin", "HEAD"])).toBeNull();
    for (const operand of [
      "git@elsewhere.example:x/y.git",
      "ssh://git@elsewhere.example/x.git",
      "./other",
      "~",
      "host.example:repo",
    ])
      expect(gitRemoteRuleVerdict("push", [operand, "HEAD"])?.decision, operand).toBe("ask");
    expect(gitRemoteRuleVerdict("push", ["upstream", "HEAD"])?.decision).toBe("ask");
  });
});

// Security review of this change: text past the decoder cap counts as a decoder, and the `eval` branch used to answer that with a question
// ALONE, so `eval '$(git push --force origin main<4 KB of spaces>)'` (a form the outer lexer does not judge) went from a deny to an ask.
describe("the decoder cap cannot turn a deny into an ask", () => {
  const PAD = " ".repeat(MAX_DECODER_INPUT + 4);
  const FORCE_PUSH_OF_MAIN = "git push --force origin main";
  const FORMS: ReadonlyArray<readonly [string, (body: string) => string]> = [
    ["single quotes", (body) => `eval '$(${body})'`],
    ["an escaped dollar", (body) => `eval "\\$(${body})"`],
    ["ANSI-C quotes", (body) => `eval $'$(${body})'`],
    ["double quotes", (body) => `eval "$(${body})"`],
    ["a process substitution", (body) => `source <(${body})`],
  ];

  it.each(FORMS)(
    "%s: a force-push of main is denied with and without the padding",
    (_name, wrap) => {
      expect(decide(wrap(FORCE_PUSH_OF_MAIN))).toBe("deny");
      expect(decide(wrap(`${FORCE_PUSH_OF_MAIN}${PAD}`))).toBe("deny");
    },
  );

  it("still asks about an over-long substitution that holds nothing to deny", () => {
    expect(decide(`eval '$(ssh-agent -s${PAD})'`)).toBe("ask");
    expect(decide("eval '$(ssh-agent -s)'")).toBe("allow");
  });
});
