# Troubleshooting test processes

Use this guide when Bun prints test results but does not exit, or when one test
file appears to run indefinitely.

## Establish the symptom

Run the project command first:

```sh
bun run test
```

If assertions complete but the process remains alive, a module probably left an
event-loop handle open. Common sources:

- database connections;
- referenced timers;
- UDP, HTTP, or WebSocket servers;
- child processes;
- imported modules that start services at module load.

The last file printed is not necessarily responsible. A handle opened by an
earlier file can keep the shared test process alive.

## Isolate the owner

Run files in isolated processes:

```sh
bun test --isolate
```

Then narrow to suspected files:

```sh
bun test test/suspect.test.ts
bun test test/suspect.test.ts test/dependent.test.ts
```

Pair testing is useful when the leak depends on import order or shared state.

For temporary local diagnosis, inspect active handles in teardown:

```ts
console.log(process._getActiveHandles?.());
console.log(process._getActiveRequests?.());
```

Remove this instrumentation after identifying the owner.

## Common fixes

- Pass fake adapters explicitly. Optional helper defaults often construct the
  production dependency.
- Close databases, sockets, servers, and child processes in teardown.
- Clear long-lived timers, or call `unref()` when a timer must not keep the
  process alive.
- Avoid module-level initialization that opens resources before the test can
  arrange teardown.
- Prefer isolated temporary databases and data directories.

## Historical example: default memory adapter

`apps/backend/test/ai/chat/chat-generations.test.ts` once omitted its fake memory argument.
fell back to the production memory store, which opened a live database
connection. The visible hang appeared in a later test file.

The contract-defending fix was to pass the dependency explicitly:

```ts
const generations = await listThreadGenerations("lap-42", fakeMemory);
await resolveActiveThread("lap-42", fakeMemory);
```

Use this pattern whenever a helper can resolve a production adapter by default.

## Distinguish leaks from failures

A failing assertion that returns control is not a hang. Diagnose current
failures from their output rather than maintaining a dated exception list in
documentation.

## Reused results in CI

On a pull request, the unit, tooling, and integration jobs reuse the passing
result of every package whose inputs did not change since an earlier push or the
last `main` run. CI runs a package's whole suite or none of it; only local
`--affected` runs narrow a package to the affected files. Failed results are
never stored. Runs on `main` and manual runs reuse nothing, and pull requests
from forks can read stored results but not save new ones.

The job summary shows how many test tasks were reused and how many ran. If a
test passes on a pull request and fails on `main`, compare the inputs of its task
first. A test that reads a file outside its package must declare that file, or a
change to it reuses the old result:

```sh
CI=true bun packages/tooling/test/run-turbo.ts test:unit --filter=@raceiq/shared --dry=json
```

List the file under `inputs` of the suite's task in the package's `turbo.json`. If
the package does not configure that suite, add it to `readsOutsideOwner` in
`packages/tooling/test/turbo-inputs.ts`.
