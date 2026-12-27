import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handoffParts } from '../src/patch.ts'

test('user text after a piped patch stays outside the folded diff', () => {
  const patch =
    'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-before\n+after\n \n+![image](./file)\n'
  const next = 'diff --git a/b b/b\r\n--- a/b\r\n+++ b/b\r\n'
  assert.deepEqual(handoffParts('Review\n\n' + patch + '\n\nSelected λ漢字 🌱\n\n' + next), [
    { source: 'Review', patch: false },
    { source: patch, patch: true },
    { source: 'Selected λ漢字 🌱', patch: false },
    { source: next, patch: true },
  ])
  const binary = 'diff --git a/a b/a\nGIT binary patch\nliteral 1\nXY\n\nliteral 0\nXZ\n\n' + next
  assert.deepEqual(handoffParts(binary), [{ source: binary, patch: true }])
  assert.deepEqual(handoffParts('diff --git is a command'), [
    { source: 'diff --git is a command', patch: false },
  ])
})
