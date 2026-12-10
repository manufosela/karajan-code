# Each language spends the PR line budget at its own rate, chosen automatically by file extension

Status: proposed
Date: 2026-12-10

## Context

Swift and other verbose languages need more lines for the same change than JS/TS; a single 200-line limit forces artificial splits in an iOS repo (asked by the user on 2026-12-10: Swift 400, JS 200, a policy per language, automatic by default)

## Decision

The configured limit stays the base (JS/TS). Each file's net lines are divided by its language factor before they are compared: Swift and Objective-C 2; Kotlin, Java, C#, Dart, Scala, C and C++ 1.5; Go, Rust, PHP and web templates/styles 1.25; JS/TS, Python, Ruby and anything else 1. Tests use the same factors on their own budget. A mixed PR spends each language's share of one budget. Alternatives: one limit per language judged apart (a PR could add 200 JS plus 400 Swift, so twice the review load); a repo-wide limit by detected stack (wrong for mixed repos). Greenfield answer: review effort tracks change size per language, so a weighted single budget is the canonical form

## Consequences

Numbers stay identical for JS/TS repos. The factor table is a product decision the user validates (this ADR is proposed); changing it later changes every repo's budget, so it lives in one place
