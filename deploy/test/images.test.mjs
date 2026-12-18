import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { verifyLocalImages, ensureReleaseImages } from "../images.mjs";

const context = {
  delivery: "archive",
  platform: "linux/amd64",
  images: {
    api: `hehuoda-local/api:${"a".repeat(40)}`,
    web: `hehuoda-local/web:${"a".repeat(40)}`,
  },
  imageIds: {
    api: `sha256:${"1".repeat(64)}`,
    web: `sha256:${"2".repeat(64)}`,
  },
};
test("local image identity and platform are checked without falling back to pulls", () => {
  const commands = [];
  const run = (args) => {
    commands.push(args);
    const service = args.at(-1).includes("/api:") ? "api" : "web";
    return JSON.stringify([
      { Id: context.imageIds[service], Os: "linux", Architecture: "amd64" },
    ]);
  };
  assert.deepEqual(verifyLocalImages(context, run), context.imageIds);
  assert.deepEqual(ensureReleaseImages(context, run), context.imageIds);
  assert.equal(
    commands.some((c) => c.includes("pull")),
    false,
  );
  assert.throws(() =>
    verifyLocalImages(context, () =>
      JSON.stringify([
        { Id: context.imageIds.api, Os: "linux", Architecture: "arm64" },
      ]),
    ),
  );
  assert.throws(() =>
    verifyLocalImages(context, () =>
      JSON.stringify([
        { Id: `sha256:${"3".repeat(64)}`, Os: "linux", Architecture: "amd64" },
      ]),
    ),
  );
});

test("Dockerfile dependencies stage copies every workspace package manifest before offline install", () => {
  const root = new URL("../../", import.meta.url);
  const workspace = parse(
    readFileSync(new URL("pnpm-workspace.yaml", root), "utf8"),
  );
  const manifests = [];
  for (const pattern of workspace.packages || []) {
    const base = pattern.replace(/\/\*$/, "");
    const dirUrl = new URL(`${base}/`, root);
    if (pattern.endsWith("/*")) {
      for (const entry of readdirSync(dirUrl, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = `${base}/${entry.name}/package.json`;
        if (existsSync(new URL(rel, root))) manifests.push(rel);
      }
    } else {
      const rel = `${base}/package.json`;
      if (existsSync(new URL(rel, root))) manifests.push(rel);
    }
  }
  assert.ok(manifests.includes("apps/client/package.json"));

  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  const stage = dockerfile.match(
    /FROM\s+[^\r\n]+\s+AS\s+dependencies\b[\s\S]*?pnpm install --offline --frozen-lockfile/,
  );
  assert.ok(
    stage,
    "Dockerfile must define a dependencies offline install stage",
  );

  for (const rel of manifests) {
    assert.ok(
      stage[0].includes(`COPY ${rel} ./${rel}`),
      `Dockerfile dependencies stage is missing COPY ${rel} ./${rel}`,
    );
  }
});
