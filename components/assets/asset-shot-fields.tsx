"use client";

import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { ATTRIBUTES, ATTRIBUTE_KEYS, type AttributeKey } from "@/lib/assets/attributes";
import type { AssetKind } from "@/lib/db/enums";

export type ShotValues = Record<AttributeKey, string>;

const SHOT_ON = [
  { value: "iphone", label: "iPhone" },
  { value: "pro_camera", label: "Pro camera" },
];

interface Props {
  idPrefix: string;
  kind: AssetKind;
  values: ShotValues;
  onChange: (key: AttributeKey, value: string) => void;
  shotOn: string;
  onShotOnChange: (value: string) => void;
}

/** How it was shot, as labelled dropdowns: Shot, Camera (clips only), Setting, People, Time of day, and Shot on. "" is Not set. */
export function AssetShotFields({ idPrefix, kind, values, onChange, shotOn, onShotOnChange }: Props) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">How it was shot</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {ATTRIBUTE_KEYS.filter((k) => k !== "motion" || kind === "video").map((k) => (
          <div key={k} className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-${k}`}>{ATTRIBUTES[k].label}</Label>
            <OptionSelect
              id={`${idPrefix}-${k}`}
              value={values[k]}
              onChange={(v) => onChange(k, v)}
              options={ATTRIBUTES[k].values.map((v) => ({ value: v, label: ATTRIBUTES[k].names[v] ?? v }))}
              noneLabel="Not set"
            />
          </div>
        ))}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-shot-on`}>Shot on</Label>
          <OptionSelect id={`${idPrefix}-shot-on`} value={shotOn} onChange={onShotOnChange} options={SHOT_ON} noneLabel="Not set" />
        </div>
      </div>
    </fieldset>
  );
}
