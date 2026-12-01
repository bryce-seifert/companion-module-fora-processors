# companion-module-fora-processors

See [HELP.md](./companion/HELP.md) and [LICENSE](./LICENSE)

## Tests

```bash
yarn test
```

Runs offline against fixtures recorded from real units (`src/__tests__/fixtures/`): the model specs, the control tables against what each unit serves, and the connection itself against a local Ember+ provider serving the fixture. Known unit quirks are listed in `src/__tests__/tables.test.ts`.

With units on the network, the read-only live checks also run:

```bash
FORA_1616_HOST=<address> FORA_9600_HOST=<address> yarn test:live
```

After changing the definitions, or on new firmware, re-record a fixture (read-only) and review its diff:

```bash
yarn build && node scripts/capture-fixture.mjs <1616|9600> <address>
```
