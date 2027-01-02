/** Whoever has a copy of the database can try passwords as fast as their machines allow */
export const PASSWORD_MIN = 12;

export interface NewPassword {
  value: string;
  repeated: string;
}

export function newPasswordProblem({ value, repeated }: NewPassword): string | null {
  if ([...value].length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  return value === repeated ? null : "The two passwords are not the same.";
}
