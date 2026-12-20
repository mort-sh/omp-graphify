#!/usr/bin/env bun
// `bun run test`: `bun test` with the arguments given, each test file in fresh modules on Bun 1.5 and later.
//
// Importing omp's package root installs its legacy-plugin shim as a process-wide Bun plugin. Under Bun 1.5.0 a second
// test file that imports the package root then fails with "Export named 'streamSimple' not found in module
// .../legacy-pi-ai-shim.ts" (omp 19.5.1 to 19.8.6), while each file passes on its own. `--isolate=modules` loads each
// file's modules afresh; Bun before 1.5 has no such flag and does not need it.
const isolate = Bun.semver.satisfies(Bun.version, ">=1.5.0") ? ["--isolate=modules"] : [];
const proc = Bun.spawn([process.execPath, "test", ...isolate, ...process.argv.slice(2)], {
	stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await proc.exited);

export {};
