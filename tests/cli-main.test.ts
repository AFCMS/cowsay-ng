import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough, Readable } from "node:stream";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import metadata from "../package.json" with { type: "json" };
import { main } from "../src/cli/main.ts";

describe("CLI command execution", () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cowsay-cli-"));
    await mkdir(join(directory, "truecolor"));
    await mkdir(join(directory, "empty"));
    await Promise.all([
      writeFile(join(directory, "default.cow"), "$the_cow = <<EOC;\nbasic $thoughts\nEOC\n"),
      writeFile(join(directory, "truecolor", "rgb.cow"), "$the_cow = <<EOC;\ncolor\nEOC\n"),
      writeFile(join(directory, "broken.cow"), "not a template\n"),
      writeFile(join(directory, "legacy.pm"), ""),
    ]);
  });

  beforeEach(() => {
    vi.stubEnv("COWPATH", directory);
    vi.stubEnv("COWSAY_ONLY_COWPATH", "1");
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  function terminal(args: string[], input: Iterable<string | Promise<string>> = [], isTTY = false) {
    process.argv = [process.execPath, "cowsay-ng", ...args];
    const stdout = Object.assign(new PassThrough(), { isTTY });
    const stderr = new PassThrough();
    vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from(input) as typeof process.stdin);
    vi.spyOn(process, "stdout", "get").mockReturnValue(stdout as unknown as typeof process.stdout);
    vi.spyOn(process, "stderr", "get").mockReturnValue(stderr as unknown as typeof process.stderr);
    return {
      stdout,
      output: () => String(stdout.read() ?? ""),
      errors: () => String(stderr.read() ?? ""),
    };
  }

  it("reports help before version when both are requested", async () => {
    const { output } = terminal(["-h", "--version"]);
    await main(true);
    expect(output()).toContain("Usage: cowthink-ng");
  });

  it("prints the package version", async () => {
    const { output } = terminal(["--version"]);
    await main(false);
    expect(output()).toBe(`cowsay-ng ${metadata.version}\n`);
  });

  it.each([
    ["hello", " world\n"],
    ["hello", " world"],
  ])("reads through EOF without requiring a final newline (%j, %j)", async (first, last) => {
    const { output } = terminal(["-n"], [first, last]);
    await main(true);
    expect(output()).toBe(" _____________\n( hello world )\n -------------\nbasic o\n");
  });

  it("joins message operands instead of reading stdin", async () => {
    const { output } = terminal(["hello", "-n"], ["ignored"]);
    await main(false);
    expect(output()).toBe(" __________\n< hello -n >\n ----------\nbasic \\\n");
  });

  it("lists cows without compiling the templates when piped", async () => {
    const { output, errors } = terminal(["-l"]);
    await main(false);
    expect(output()).toBe("broken\ndefault\ntruecolor/rgb\n");
    expect(errors()).toBe("");
  });

  it("groups cow names by nonempty directory on a terminal", async () => {
    vi.stubEnv("COWPATH", [join(directory, "empty"), directory].join(delimiter));
    const { output } = terminal(["-l"], [], true);
    await main(false);
    expect(output()).toBe(`Cow files in ${directory}:\nbroken default truecolor/rgb\n`);
  });

  it.each([
    ["-r", "basic \\"],
    ["-rC", "color"],
  ])("applies the color filter for random selection with %s", async (flag, artwork) => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { output } = terminal([flag, "hi"]);
    await main(false);
    expect(output()).toBe(` ____\n< hi >\n ----\n${artwork}\n`);
  });

  it.each([
    ["-r", "No cowfiles found on COWPATH"],
    ["-n", "-n requires stdin input; message arguments are not supported"],
    ["-flegacy.pm", "Perl module (.pm) cows are not supported"],
  ])("reports a concise failure for %s", async (flag, message) => {
    if (flag === "-r") {
      vi.stubEnv("COWPATH", join(directory, "empty"));
    }
    const { output, errors } = terminal([flag, "hi"]);
    await main(false);
    expect(output()).toBe("");
    expect(errors()).toBe(`cowsay-ng: ${message}\n`);
    expect(process.exitCode).toBe(1);
  });

  it("reports a non-Error stdin failure without crashing", async () => {
    function* unavailableInput() {
      yield Promise.reject<string>("stdin unavailable");
    }

    const { errors } = terminal([], unavailableInput());
    await main(false);
    expect(errors()).toBe("cowsay-ng: stdin unavailable\n");
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ["EPIPE", 0, ""],
    ["EIO", 1, "cowsay-ng: write failed\n"],
  ])("exits with the expected status after %s", async (code, status, diagnostic) => {
    const { stdout, errors } = terminal(["--version"]);
    const stop = new Error("process exited");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw stop;
    });
    await main(false);

    const failure = Object.assign(new Error("write failed"), { code });
    expect(() => stdout.emit("error", failure)).toThrow(stop);
    expect(exit).toHaveBeenCalledWith(status);
    expect(errors()).toBe(diagnostic);
  });
});
