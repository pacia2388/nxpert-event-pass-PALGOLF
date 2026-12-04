function startOfDay(value: string | Date): number {
  const day = new Date(value);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

// Check-in uses the start and end dates, inclusive, regardless of the event's start time.
export function checkInWindow(startsAt: string, endsAt: string, now = new Date()) {
  const today = startOfDay(now);
  if (today < startOfDay(startsAt)) return 'upcoming';
  if (today > startOfDay(endsAt)) return 'ended';
  return 'open';
}
