export default function Placeholder({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center">
      <div className="text-sm text-ink">{title}</div>
      <div className="text-xs text-muted">{hint}</div>
    </div>
  );
}
