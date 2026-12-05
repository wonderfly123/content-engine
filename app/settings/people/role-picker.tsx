"use client";

import { ORGANIZATION_ROLES, ROLE_DESCRIPTION, ROLE_LABEL, type OrganizationRole } from "@/lib/auth/roles";

interface Props {
  /** Makes the radio group's name unique when more than one picker is on the page. */
  name: string;
  value: OrganizationRole;
  onChange: (role: OrganizationRole) => void;
  disabled?: boolean;
}

/** The four roles, each with a one-line description of what it can do. */
export function RolePicker({ name, value, onChange, disabled }: Props) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">Role</legend>
      {ORGANIZATION_ROLES.map((role) => (
        <label key={role} className="flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 text-sm has-[:checked]:border-foreground/40 has-[:checked]:bg-muted/40">
          <input type="radio" name={name} className="mt-1" checked={value === role} onChange={() => onChange(role)} />
          <span className="min-w-0">
            <span className="block font-medium">{ROLE_LABEL[role]}</span>
            <span className="block text-xs text-muted-foreground">{ROLE_DESCRIPTION[role]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
