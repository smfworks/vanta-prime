import { THEME_OPTIONS, useTheme } from "../theme.js";
import { SegmentedControl } from "./ui/SegmentedControl.js";

export function ThemeSelector() {
  const [theme, setTheme] = useTheme();
  return (
    <SegmentedControl label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />
  );
}
