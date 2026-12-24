/** Parse a valid last holiday date, using the local calendar day as the cutoff. */
export function parseHolidayDate(value: string): Date | null {
  const parts = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (!parts) return null;

  const [, dayText, monthText, yearText] = parts;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;

  const today = new Date(Date.now());
  today.setHours(0, 0, 0, 0);
  return date < today ? null : date;
}
