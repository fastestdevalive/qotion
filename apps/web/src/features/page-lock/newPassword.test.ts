import { expect, it } from "vitest";
import { newPasswordProblem } from "./newPassword.ts";

it.each([
  ["eleven char", "eleven char", "Use at least 12 characters."],
  ["twelve chars", "twelve chars", null],
  ["twelve chars", "twelve char", "The two passwords are not the same."],
  // Six characters, twelve as JavaScript counts them
  ["🦊🦊🦊🦊🦊🦊", "🦊🦊🦊🦊🦊🦊", "Use at least 12 characters."],
])("a new password %s, repeated as %s: %s", (value, repeated, problem) => {
  expect(newPasswordProblem({ value, repeated })).toBe(problem);
});
