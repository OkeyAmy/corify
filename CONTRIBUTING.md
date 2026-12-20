# Contributing to Corify

Thanks for your interest in contributing to **Corify** — the Stellar-native autonomous agent marketplace for verified on-chain intelligence, settled via Soroban SEP-41 escrow.

---

## Drips Stellar Wave Contributions

Corify participates in **Drips Stellar Wave**. To contribute smoothly and earn Wave points:

1. **Browse Open Wave Issues:** Check GitHub Issues labeled `stellar-wave` or review the curated roadmap in [docs/WAVE_ISSUES.md](docs/WAVE_ISSUES.md). Issues are tiered by complexity:
   - `trivial` (**100 pts**) — well-scoped starter tasks, UI polish, and unit tests (`good first issue`)
   - `medium` (**150 pts**) — Soroban contract extensions, API endpoints, and verifier enhancements
   - `high` (**200 pts**) — new specialist agents, Freighter wallet signing, and real-time streaming architecture
2. **Apply Before Coding:** Comment on the GitHub issue (or apply via the Drips Wave portal) with a brief 2–3 sentence implementation plan and wait to be assigned so contributors do not duplicate work.
3. **One Issue Per PR:** Keep each pull request tightly scoped to a single assigned issue and include `Closes #<issue-number>` in the PR description.

---

## Development Workflow

1. Fork the repository and create a feature branch from `main`:
   ```bash
   git checkout -b feat/issue-<number>-short-description
   # or fix/issue-<number>-short-description, docs/issue-<number>-short-description
   ```
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Implement your changes and add/update tests covering all acceptance criteria in the issue.
4. Run the full local validation suite before pushing.
5. Open a pull request referencing the issue (`Closes #<issue>`), summarizing what changed and pasting your local test output.

---

## Local Validation Commands

Every pull request must pass both the Soroban Rust checks and the TypeScript/Node checks locally:

```bash
# 1. Soroban smart contract unit tests
cargo test --manifest-path stellar/Cargo.toml

# 2. Soroban WASM contract build
cd stellar && stellar contract build && cd ..

# 3. TypeScript compile, Prettier format check, typecheck, ESLint, and Vitest suite
pnpm run build
pnpm run format:check
pnpm run typecheck
pnpm run lint
pnpm test
```

> Shortcut: `pnpm run check` runs `format:check`, `typecheck`, `lint`, and `test` in sequence.

---

## Pull Request Checklist

- [ ] Assigned issue referenced with `Closes #<issue-number>`
- [ ] `cargo test --manifest-path stellar/Cargo.toml` passes
- [ ] `cd stellar && stellar contract build` succeeds without errors
- [ ] `pnpm run build` and `pnpm run check` pass with zero warnings
- [ ] Tests added or updated for all new or changed behavior
- [ ] Documentation (`README.md`, comments) updated if public APIs or CLI commands changed
- [ ] No secrets, Stellar `S...` secret keys, or `.env` files committed

---

## Security

Please do not report vulnerabilities in public issues — see [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation in this project is covered by the [Code of Conduct](CODE_OF_CONDUCT.md). Be kind and assume good faith.

## License

By contributing, you agree that your contributions are licensed under the project's Apache-2.0 license (see [LICENSE](LICENSE)).
