# 0009 — Sign and notarize the Mac build locally; ship Windows unsigned for now

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
The Hop Holdings Developer ID Application certificate (already used for UsageScout) is in Matt's Mac keychain.
Putting it in GitHub Actions secrets would copy the signing key off that Mac.

## Decision
CI builds unsigned artifacts for every OS. A local script (`tools/sign-mac.sh`) on Matt's Mac signs the
Mac build with the existing Developer ID certificate and notarizes it with a `notarytool` keychain profile.
Windows ships unsigned until field testing shows SmartScreen, Smart App Control or EDR blocks are a real problem.

## Alternatives considered
- **Sign in CI** — fully automated releases, but the .p12 and notary key live in GitHub secrets.
- **Buy Windows signing now** — cost before evidence that it's needed.

## Consequences
Mac releases need Matt's Mac. Windows may hit Smart App Control (no "Run anyway") on some Windows 11 PCs.
