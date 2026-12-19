import { Check, Monitor } from "lucide-react";
import { THEMES, getTheme, type Theme, type ThemePref } from "../../theme/themes";
import { themeStore, useThemeState } from "../../theme/themeStore";

/**
 * Swatch drawn with the target theme's own colours, so it previews the theme regardless of the active one.
 * Two cues besides the canvas: a text-colour dot inside the panel and an accent bar.
 * forced-color-adjust: none keeps the preview visible in Windows high-contrast mode.
 */
function Swatch({ theme }: { theme: Theme }) {
  const t = theme.tokens;
  return (
    <span aria-hidden className="flex h-7 w-14 shrink-0 items-center gap-1 overflow-hidden rounded border border-control pl-1.5 [forced-color-adjust:none]" style={{ background: t.surface }}>
      <span className="flex h-4 w-5 items-center justify-center rounded-sm" style={{ background: t.panel, boxShadow: `inset 0 0 0 1px ${t.line}` }}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: t.ink }} />
      </span>
      <span className="h-4 w-1.5 rounded-sm" style={{ background: t.accent }} />
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: t.muted }} />
    </span>
  );
}

function SystemSwatch() {
  const d = getTheme("dark").tokens, l = getTheme("light").tokens;
  return (
    <span aria-hidden className="relative flex h-7 w-14 shrink-0 overflow-hidden rounded border border-control [forced-color-adjust:none]">
      <span className="h-full w-1/2" style={{ background: l.surface }} />
      <span className="h-full w-1/2" style={{ background: d.surface }} />
      <Monitor size={14} className="absolute inset-0 m-auto" style={{ color: l.accent, filter: `drop-shadow(0 0 1px ${d.ink})` }} />
    </span>
  );
}

export default function ThemePicker() {
  const { pref, os } = useThemeState();
  const options: { value: ThemePref; label: string; hint?: string; swatch: React.ReactNode }[] = [
    { value: "system", label: "System", hint: `follows your OS, now ${os}`, swatch: <SystemSwatch /> },
    ...THEMES.map((t) => ({ value: t.id as ThemePref, label: t.label, swatch: <Swatch theme={t} /> })),
  ];
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-2">
      {options.map((o) => {
        const on = pref === o.value;
        return (
          <label
            key={o.value}
            className={`flex cursor-pointer items-center gap-2 rounded border-2 px-2 py-1.5 text-xs hover:bg-line/50 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
              on ? "border-accent bg-accent/10 forced-colors:border-[Highlight]" : "border-control forced-colors:border-[ButtonBorder]"
            }`}
          >
            <input type="radio" name="wm-theme" value={o.value} checked={on} onChange={() => themeStore.setPref(o.value)} className="sr-only" />
            {o.swatch}
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{o.label}</span>
              {o.hint && <span className="block text-[10px] text-muted">{o.hint}</span>}
            </span>
            {on && <Check size={14} aria-hidden className="shrink-0 text-accent forced-colors:text-[Highlight]" />}
          </label>
        );
      })}
    </div>
  );
}
