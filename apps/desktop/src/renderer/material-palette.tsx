import { AppButton } from "./ui";
import { MaterialIcon } from "./material-icons";

const names = { citron: "青柚", lavender: "薰衣草", salt: "海盐" };
export type PaletteName = keyof typeof names;

export function Palette({ value, onChange }: { value: PaletteName; onChange(value: PaletteName): void }) {
  return <div className="material-palette" role="group" aria-label="选择配色">
    {(Object.keys(names) as PaletteName[]).map((key) => (
      <AppButton key={key} onClick={() => onChange(key)} aria-pressed={key === value} variant="quiet">
        <i aria-hidden="true" data-swatch={key} />{names[key]}{key === value && <MaterialIcon name="check" />}
      </AppButton>
    ))}
  </div>;
}
