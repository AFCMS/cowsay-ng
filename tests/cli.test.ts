import { mkdtemp, mkdir, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { parseCliArgs } from "../src/cli/args.ts";
import { cowPath, definedCows, discover, selectCow, resolveCow } from "../src/cli/discovery.ts";

vi.mock("node:fs/promises", { spy: true });

describe("Perl option adapter", () => {
  it("supports grouping, attached values, and the fixed face precedence", () => {
    expect(parseCliArgs(["-yd", "-e^^", "-TVV", "-W8", "hello", "-n"]).options).toEqual({
      eyes: "..",
      tongue: "U ",
      wrapColumn: 8,
      preserveWhitespace: false,
    });
    expect(parseCliArgs(["-by", "-fsmall", "hello", "-n"]).message).toEqual(["hello", "-n"]);
    expect(parseCliArgs(["-ne", "", "--", "-hello"]).options).toEqual({
      eyes: "",
      preserveWhitespace: true,
    });
    expect(parseCliArgs(["--", "--version"]).version).toBe(false);
    expect(parseCliArgs(["-", "-b"]).message).toEqual(["-", "-b"]);
    expect(parseCliArgs(["0"]).message).toEqual(["0"]);
  });
  it.each([
    { args: ["-f"], message: "Option -f requires a value" },
    { args: ["-q"], message: "Unknown option: -q" },
    { args: ["--unknown"], message: "Unknown option: --unknown" },
    { args: ["-W1"], message: "-W must be an integer of at least 2" },
    { args: ["-W2.5"], message: "-W must be an integer of at least 2" },
    { args: ["-WInfinity"], message: "-W must be an integer of at least 2" },
  ])("rejects invalid arguments $args", ({ args, message }) => {
    expect(() => parseCliArgs(args)).toThrow(message);
  });
  it.each(["", "0", "00", "01", "true", "false", "-d", "--", "=", ":value"])(
    "preserves string option values %j without coercion",
    (value) => {
      const parsed = parseCliArgs(["-e", value, "-T", value, "-f", value, "hello"]);
      expect(parsed.options.eyes).toBe(value);
      expect(parsed.options.tongue).toBe(value);
      expect(parsed.cow).toBe(value);
      expect(parsed.message).toEqual(["hello"]);
    },
  );
  it("keeps the last repeated value and does not leak parser state between calls", () => {
    const parsed = parseCliArgs([
      "-e00",
      "-e",
      "",
      "-T0",
      "-T01",
      "-fsmall",
      "-fdefault",
      "-W8",
      "-W20",
      "-bb",
      "--help",
    ]);
    expect(parsed.options).toEqual({
      eyes: "==",
      tongue: "01",
      wrapColumn: 20,
      preserveWhitespace: false,
    });
    expect(parsed.cow).toBe("default");
    expect(parsed.help).toBe(true);
    expect(parseCliArgs([])).toEqual({
      options: { preserveWhitespace: false },
      message: [],
      cow: undefined,
      random: false,
      color: false,
      list: false,
      help: false,
      version: false,
    });
    expect(parseCliArgs(["-e00", "-e", ""]).options.eyes).toBe("");
  });
});

describe("prefix-relative cow discovery", () => {
  it("preserves directory precedence, optional paths, recursive names, and existing files", async () => {
    const prefix = await mkdtemp(join(tmpdir(), "cowsay-discovery-"));
    try {
      const site = join(prefix, "share/cowsay/site-cows");
      const bundled = join(prefix, "share/cowsay/cows");
      const config = join(prefix, "etc/cowsay/cowpath.d");
      const configured = join(prefix, "configured");
      const user = join(prefix, "user");
      await Promise.all(
        [site, join(bundled, "truecolor"), join(config, "directory.path"), configured, user].map(
          (path) => mkdir(path, { recursive: true }),
        ),
      );
      await Promise.all(
        [
          [join(site, "same.cow"), "site"],
          [join(bundled, "same.cow"), "bundled"],
          [join(bundled, "truecolor/rgb.cow"), "color"],
          [join(bundled, "exact"), "no extension"],
          [join(configured, "added.cow"), "added"],
          [join(user, "user.cow"), "user"],
          [join(config, "10-extra.path"), configured + "\n"],
          [join(config, "20-user.path"), user],
          [join(config, "ignored.txt"), "/should-not-appear"],
        ].map(([path, content]) => writeFile(path!, content!)),
      );
      const paths = await cowPath(prefix, { COWPATH: [user, "", site].join(delimiter) });
      expect(paths).toEqual([site, bundled, configured, user]);
      expect(await cowPath(prefix, { COWPATH: user, COWSAY_ONLY_COWPATH: "1" })).toEqual([user]);
      expect(await cowPath(prefix, { COWSAY_ONLY_COWPATH: "1" })).toEqual([
        site,
        bundled,
        configured,
        user,
      ]);
      expect(await definedCows(paths)).toEqual(["added", "same", "truecolor/rgb", "user"]);
      expect(await resolveCow("same", paths)).toBe(join(site, "same.cow"));
      expect(await resolveCow("same.cow", paths)).toBe(join(site, "same.cow"));
      expect(await resolveCow("exact", paths)).toBe(join(bundled, "exact"));
      expect(await selectCow(join(user, "user.cow"), paths)).toBe(join(user, "user.cow"));
      expect(await selectCow("truecolor/rgb", [join(bundled, "exact"), ...paths])).toBe(
        join(bundled, "truecolor/rgb.cow"),
      );
      expect(await discover(join(prefix, "missing"))).toEqual([]);
      expect(await discover(join(bundled, "exact"))).toEqual([]);
      await expect(resolveCow("missing", paths)).rejects.toThrow("Could not find cowfile");
    } finally {
      await rm(prefix, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "lists file aliases without following directory links or dangling links",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "cowsay-links-"));
      try {
        await mkdir(join(directory, "nested"));
        await writeFile(join(directory, "nested", "target.cow"), "");
        await symlink("nested/target.cow", join(directory, "alias.cow"), "file");
        await symlink("nested", join(directory, "directory.cow"), "dir");
        await symlink("missing.cow", join(directory, "dangling.cow"), "file");

        expect(await discover(directory)).toEqual(["alias", "nested/target"]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "uses system configuration for a /usr installation",
    async () => {
      vi.mocked(readdir).mockResolvedValueOnce([]);

      await cowPath("/usr", {});

      expect(readdir).toHaveBeenLastCalledWith("/etc/cowsay/cowpath.d");
    },
  );

  it("does not mistake filesystem errors for missing cows or configuration", async () => {
    const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
    vi.mocked(stat).mockRejectedValueOnce(denied);
    await expect(selectCow("default.cow", [])).rejects.toBe(denied);
    vi.mocked(readdir).mockRejectedValueOnce(denied);
    await expect(discover("unreadable")).rejects.toBe(denied);
    vi.mocked(readdir).mockRejectedValueOnce(denied);
    await expect(cowPath("unreadable", {})).rejects.toBe(denied);
  });
});
