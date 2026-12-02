// One settings row: label on the left, control on the right. Phones always
// stack the control under its label at full width, so every row reads alike.
export default function SettingRow({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor?: string
  children: React.ReactNode
}) {
  const Label = htmlFor ? 'label' : 'span'
  return (
    <div className="flex flex-col items-stretch gap-2 py-3 sm:min-h-[52px] sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4 sm:py-2">
      <Label htmlFor={htmlFor} className="text-sm font-medium text-[var(--theme-text-soft)]">
        {label}
      </Label>
      {children}
    </div>
  )
}
